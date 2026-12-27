"""Original ph3 editor mark by himajin-9, NYSL 0.9982. Run with Python 3."""
from pathlib import Path
from struct import pack
from zlib import crc32


def chunk(tag, data):
    return pack('>I', len(data)) + tag + data + pack('>I', crc32(tag + data))


def pixel(x, y):
    # Teal prompt and gold caret on a rounded midnight square.
    if max(abs(x) - 10, 0)**2 + max(abs(y) - 10, 0)**2 > 36:
        return bytes(4)
    if abs(x + abs(y) - 1) <= 2 and abs(y) <= 8:
        return bytes.fromhex('84e6cfff')
    if 4 <= x < 7 and abs(y) < 8:
        return bytes.fromhex('ffda93ff')
    return bytes.fromhex('162337ff')


def png(n):
    from zlib import compress
    coords = [(i + .5) * 32 / n - 16 for i in range(n)]
    rows = b''.join(b'\0' + b''.join(pixel(x, y) for x in coords) for y in coords)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', pack('>IIBBBBB', n, n, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', compress(rows, 9)) + chunk(b'IEND', b''))


if __name__ == '__main__':
    sizes = [16, 32, 48, 64, 128, 256]
    header = pack('<HHH', 0, 1, len(sizes))
    data = b''
    for size in sizes:
        image = png(size)
        header += pack('<BBBBHHII', size % 256, size % 256, 0, 0, 1, 32,
                       len(image), 6 + 16 * len(sizes) + len(data))
        data += image
    Path(__file__).with_name('editor.ico').write_bytes(header + data)
