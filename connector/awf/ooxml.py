import io
import re
import sys
from xml.etree import ElementTree as xml
from zipfile import ZipFile


def require(condition):
    if not condition:
        raise ValueError('document')


def part(name):
    data = archive.read(name)
    require(len(data) <= 8000000 and b'\0' not in data)
    require(not re.search(br'<!DOCTYPE|<!ENTITY', data, re.I))
    return xml.fromstring(data.decode('utf-8-sig'))


def text_of(node):
    return ''.join(leaf.text or '' for leaf in node.iterfind('.//{*}t'))


def paragraphs(name):
    parts = []
    for paragraph in part(name).iterfind('.//{*}p'):
        tokens = []
        for leaf in paragraph.iter():
            kind = leaf.tag.rsplit('}', 1)[-1]
            if kind in ('t', 'tab', 'br', 'cr'):
                tokens.append((leaf.text or '') if kind == 't' else '\t' if kind == 'tab' else '\n')
        parts.append(''.join(tokens))
    return '\n'.join(parts)


def pages(pattern):
    found = [name for name in names if re.fullmatch(pattern, name)]
    require(0 < len(found) <= 256)
    return sorted(found, key=lambda name: int(re.search(r'(\d+)\.xml$', name).group(1)))


def cells(sheet):
    for cell in part(sheet).iterfind('.//{*}sheetData/{*}row/{*}c'):
        ref, kind = cell.get('r'), cell.get('t')
        require(ref and re.fullmatch('[A-Z]{1,3}[0-9]{1,7}', ref))
        value = cell.findtext('{*}v')
        if kind == 'inlineStr':
            value = text_of(cell)
        elif kind == 's':
            require(value and value.isdecimal())
            value = strings[int(value)]
        require(cell.find('{*}f') is None or value is not None)
        if value:
            yield ref + '=' + value


if sys.argv[1] == 'check':
    print('ooxml/1')
    sys.exit(0)

with ZipFile(io.BytesIO(sys.stdin.buffer.read(8000001))) as archive:
    members = archive.infolist()
    names = set(archive.namelist())
    require(len(names) == len(members) <= 2048 and '[Content_Types].xml' in names)
    require(sum(row.file_size for row in members) <= 24000000)
    require(all(not row.flag_bits & 1 and row.compress_type in (0, 8) for row in members))
    require(not any(name.lower().endswith('vbaproject.bin') for name in names))
    if sys.argv[1] == 'docx':
        document = paragraphs('word/document.xml')
        require(document.strip())
        print(document)
    elif sys.argv[1] == 'pptx':
        for name in pages(r'ppt/slides/slide\d+\.xml'):
            slide = paragraphs(name)
            require(slide.strip())
            print(name, slide, sep='\n')
    elif sys.argv[1] == 'xlsx':
        strings = [text_of(node) for node in part('xl/sharedStrings.xml').findall('{*}si')] if 'xl/sharedStrings.xml' in names else []
        for name in pages(r'xl/worksheets/sheet\d+\.xml'):
            print(name)
            count = 0
            for value in cells(name):
                print(value)
                count += 1
            require(count)
    else:
        raise ValueError('format')
