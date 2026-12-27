"""Create an offline browser ZIP from a clean distribution checkout."""
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED


def package():
    version = json.loads(Path('package.json').read_text(encoding='utf-8'))['version']
    if version not in Path('PREVIEW.txt').read_text(encoding='utf-8').splitlines()[0].split():
        raise ValueError('README version mismatch')
    files = {name: Path('dist', name) for name in ('index.html', 'editor.js', 'editor.css')}
    files['README.txt'] = Path('PREVIEW.txt')
    for name in ('dictionary-example.json', 'dictionary-example-2.json'):
        files['dictionaries/' + name] = Path(name)
    for name in ('LICENSE', 'NOTICE.md', 'CC-BY-4.0.txt'):
        files['licenses/editor/' + name] = Path('..', name)
    for name in ('monaco-editor/LICENSE', 'monaco-editor/ThirdPartyNotices.txt',
                 'dompurify/LICENSE', 'marked/LICENSE.md', 'esbuild/LICENSE.md'):
        files['licenses/' + name] = Path('node_modules', name)
    contents = {name: path.read_bytes() for name, path in files.items()}
    root = 'Ph3Editor-' + version
    Path('out').mkdir(exist_ok=True)
    dest = Path('out', root + '-browser.zip')
    with ZipFile(dest, 'x') as archive:
        for name, data in sorted(contents.items()):
            entry = ZipInfo(root + '/' + name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data, compress_type=ZIP_DEFLATED)
    print(dest)


if __name__ == '__main__':
    package()
