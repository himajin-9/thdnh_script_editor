"""Create checked Windows x64 and offline browser packages from the tested build."""
import hashlib
import json
from pathlib import Path
import shutil
import struct
import subprocess
import sys
from zipfile import ZipFile, ZIP_DEFLATED


def digest(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def read_json(file):
    return json.loads(Path(file).read_text(encoding='utf-8'))


out = Path('out')
out.mkdir(exist_ok=True)
product = read_json('package.json')
version = product['version']
lock = read_json('package-lock.json')
for record in (lock, lock['packages']['']):
    if (record['name'], record['version']) != (product['name'], version):
        raise ValueError('Package and lockfile differ')
if version not in Path('PREVIEW.txt').read_text(encoding='utf-8').splitlines()[0].split():
    raise ValueError('README version mismatch')
electron = Path('node_modules/electron')
runtime = read_json(electron / 'package.json')['version']
asset = f'electron-v{runtime}-win32-x64.zip'
expected = read_json(electron / 'checksums.json')[asset]
cache = out / asset
if not cache.exists():
    url = f'https://github.com/electron/electron/releases/download/v{runtime}/{asset}'
    partial = cache.with_suffix('.part')
    subprocess.run(['curl', '-fsSL', '--proto', '=https', '-o', partial, url], check=True)
    if digest(partial) != expected:
        raise ValueError('Electron download checksum mismatch')
    partial.replace(cache)
if digest(cache) != expected:
    raise ValueError('Electron cache checksum mismatch')

# Build from the reviewed C source, never from a pre-existing helper in the project.
zig = [sys.executable, '-m', 'ziglang']
env = json.loads(subprocess.check_output([*zig, 'env']))
if env['version'] != '0.14.1':
    raise ValueError('Install ziglang==0.14.1 for packaging')
zig_lib = Path(env['lib_dir'])
helper = out / 'stop-event.exe'
subprocess.run([*zig, 'cc', '-target', 'x86_64-windows-gnu', '-municode', '-Os',
                '-Wall', '-Wextra', '-Werror', '-s', 'native/stop-event.c', '-o', helper], check=True)
modules = ['main.cjs', 'preload.cjs', 'save.cjs', 'engine.cjs', 'linked-run.cjs', 'run-session.cjs', 'run-folders.cjs', 'diagnostic-source.cjs']
notices = {'zig/LICENSE': zig_lib.parent / 'LICENSE',
           'mingw-w64/COPYING': zig_lib / 'libc/mingw/COPYING'}

root = f'Ph3Editor-{version}/'
app = root + 'resources/app/'
manifest = dict(name=product['name'], productName=product['productName'], version=version, main='main.cjs',
                stopEventSha256=digest(helper))
native = out / f'Ph3Editor-{version}-win-x64.zip'
web = out / f'Ph3Editor-{version}-browser.zip'


def include_ui(archive, prefix):
    for doc in ('LICENSE', 'NOTICE.md', 'CC-BY-4.0.txt'):
        archive.write(Path('..') / doc, root + 'licenses/editor/' + doc)
    for doc in ('marked/LICENSE.md', 'esbuild/LICENSE.md'):
        archive.write(Path('node_modules') / doc, root + 'licenses/' + doc)
    for name in ['index.html', 'editor.js', 'editor.css']:
        archive.write(Path('dist') / name, prefix + name)
    for name in ['monaco-editor/LICENSE', 'monaco-editor/ThirdPartyNotices.txt', 'dompurify/LICENSE']:
        archive.write(Path('node_modules') / name, root + 'licenses/' + name)
    archive.write('PREVIEW.txt', root + 'README.txt')
    archive.write('dictionary-example-2.json', root + 'dictionaries/example-2.json')
    archive.write('dictionary-example.json', root + 'dictionaries/example.json')


with ZipFile(cache) as original, ZipFile(native, 'w', ZIP_DEFLATED, compresslevel=5) as archive:
    for name in original.namelist():
        if name == 'resources/default_app.asar':
            continue
        target = 'Ph3Editor.exe' if name == 'electron.exe' else name
        with original.open(name) as src, archive.open(root + target, 'w') as dst:
            shutil.copyfileobj(src, dst)
    archive.writestr(app + 'package.json', json.dumps(manifest))
    for name in modules:
        archive.write(name, app + name)
    archive.write(helper, app + helper.name)
    for name, file in notices.items():
        archive.write(file, root + 'licenses/' + name)
    include_ui(archive, app + 'dist/')

with ZipFile(web, 'w', ZIP_DEFLATED) as archive:
    include_ui(archive, root)

for path in [native, web]:
    with ZipFile(path) as archive:
        bad = archive.testzip()
        if bad:
            raise ValueError(bad)
        if path == native:
            for target in [root + 'Ph3Editor.exe', app + helper.name]:
                with archive.open(target) as exe:
                    header = exe.read(4096)
                offset = struct.unpack_from('<I', header, 60)[0]
                if header[offset:offset+6] != b'PE\0\0\x64\x86':
                    raise ValueError('Expected x64 executable')
            if json.loads(archive.read(app + 'package.json')) != manifest:
                raise ValueError('Invalid app manifest')
            if hashlib.sha256(archive.read(app + helper.name)).hexdigest() != manifest['stopEventSha256']:
                raise ValueError('Invalid stop helper')
            for name, file in notices.items():
                if archive.read(root + 'licenses/' + name) != file.read_bytes():
                    raise ValueError(name)
            for name in modules:
                if archive.read(app + name) != Path(name).read_bytes():
                    raise ValueError(name)
        elif any(name.endswith(('.exe', '.dll', '.cjs')) for name in archive.namelist()):
            raise ValueError('Native component in browser package')
        prefix = app + 'dist/' if path == native else root
        for name in ['index.html', 'editor.js', 'editor.css']:
            if archive.read(prefix + name) != (Path('dist') / name).read_bytes():
                raise ValueError(name)
    print(path, path.stat().st_size, digest(path))

# Detached release records. Neither ZIP contains its own checksum.
with (out / 'SHA256SUMS').open('w', encoding='ascii', newline='\n') as sums, \
     (out / 'CONTENTS.sha256').open('w', encoding='utf-8', newline='\n') as inventory:
    for package in (native, web):
        print(digest(package), ' ', package.name, sep='', file=sums)
        with ZipFile(package) as archive:
            for member in sorted(archive.namelist()):
                with archive.open(member) as item:
                    checksum = hashlib.file_digest(item, 'sha256').hexdigest()
                print(checksum, ' ', package.stem, '/', member, sep='', file=inventory)
