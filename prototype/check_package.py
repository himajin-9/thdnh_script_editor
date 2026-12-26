"""Compare existing editor ZIPs with a local build without extracting or executing them."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def check(condition, name):
    if not condition:
        raise ValueError(name)


def entries(archive):
    names = archive.namelist()
    check(len(names) == len(set(names)), 'duplicate ZIP path')
    return set(names)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path, help='directory containing both ZIPs')
    parser.add_argument('--build', type=Path, default=Path('out'))
    args = parser.parse_args()
    product = json.loads(Path('package.json').read_bytes())
    version = product['version']
    lock = json.loads(Path('package-lock.json').read_bytes())
    check(version == lock['version'] == lock['packages']['']['version'], 'lockfile version')
    check(version in Path('PREVIEW.txt').read_text(encoding='utf-8').splitlines()[0].split(), 'README version')
    runtime = lock['packages']['node_modules/electron']['version']
    asset = f'electron-v{runtime}-win32-x64.zip'
    cache = args.build / asset
    checksums = json.loads(Path('node_modules/electron/checksums.json').read_bytes())
    check(digest(cache) == checksums[asset], 'Electron checksum')
    root = f'Ph3Editor-{version}/'
    app = root + 'resources/app/'
    common = {root + name for name in (
        'licenses/editor/LICENSE', 'licenses/editor/NOTICE.md',
        'licenses/editor/CC-BY-4.0.txt', 'licenses/marked/LICENSE.md',
        'licenses/esbuild/LICENSE.md', 'README.txt', 'dictionaries/example.json', 'dictionaries/example-2.json',
        'licenses/monaco-editor/LICENSE', 'licenses/monaco-editor/ThirdPartyNotices.txt',
        'licenses/dompurify/LICENSE')}
    with ZipFile(cache) as electron:
        native = {root + ('Ph3Editor.exe' if name == 'electron.exe' else name)
                  for name in entries(electron) if name != 'resources/default_app.asar'}
    native.update({root + 'licenses/zig/LICENSE', root + 'licenses/mingw-w64/COPYING'})
    native.update(app + name for name in (
        'main.cjs', 'preload.cjs', 'save.cjs', 'engine.cjs', 'linked-run.cjs', 'run-session.cjs',
        'run-folders.cjs', 'diagnostic-source.cjs', 'package.json', 'stop-event.exe'))
    for platform in ('win-x64', 'browser'):
        win = platform == 'win-x64'
        filename = f'Ph3Editor-{version}-{platform}.zip'
        source = args.directory / filename
        ui = app + 'dist/' if win else root
        expected = common | {ui + name for name in ('index.html', 'editor.js', 'editor.css')}
        if win:
            expected |= native
        with ZipFile(source) as archive, ZipFile(args.build / filename) as rebuilt:
            for package in (archive, rebuilt):
                actual = entries(package)
                check(actual == expected, sorted(actual ^ expected))
            for name in sorted(expected):
                check(archive.getinfo(name).file_size == rebuilt.getinfo(name).file_size, name)
                check(archive.read(name) == rebuilt.read(name), name)
            if win:
                meta = json.loads(archive.read(app + 'package.json'))
                check(meta['version'] == version and meta['main'] == 'main.cjs', 'app version or entry')
                check(meta['name'] == product['name'] and meta['productName'] == product['productName'],
                      'product identity')
                helper = hashlib.sha256(archive.read(app + 'stop-event.exe')).hexdigest()
                check(helper == meta['stopEventSha256'], 'helper checksum')
                print('Ph3Editor.exe', hashlib.sha256(archive.read(root + 'Ph3Editor.exe')).hexdigest())
                print('stop-event.exe', helper)
            print(filename, len(expected), digest(source))


if __name__ == '__main__':
    main()
