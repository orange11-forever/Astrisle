import base64
import hashlib
import importlib.util
import io
import json
from pathlib import Path
from random import Random
import subprocess
import sys
import zipfile

from docx import Document
from openpyxl import Workbook, load_workbook
from PIL import Image
from pptx import Presentation
import pytest


MODULE = Path(__file__).parents[1] / 'worker.py'
SPEC = importlib.util.spec_from_file_location('astrisle_office_worker', MODULE)
WORKER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(WORKER)


def render(source, target):
    return WORKER.handle({'operation': 'render_source', 'source': str(source), 'output': str(target)})


def inspect(source, checks=None):
    return WORKER.handle({'operation': 'inspect_delivery', 'source': str(source), 'checks': checks or []})


def test_editable_markdown_outputs_and_atomic_replacement(tmp_path):
    source = tmp_path / 'delivery.markdown'
    source.write_text(
        '# Summary\n\n## Findings\n\nA **verified** result with a [link](https://pandoc.org/).\n\n'
        '| Item | Total |\n| --- | --- |\n| Alpha | 15 |\n\n'
        '## Next steps\n\n- Review delivery\n',
        encoding='utf8',
    )
    word, slides = tmp_path / 'report.docx', tmp_path / 'deck.pptx'
    stable = source.read_bytes()
    for target in (word, slides):
        receipt = render(source, target)
        assert receipt['ok'], receipt
        assert receipt['sourceSha256'] == hashlib.sha256(stable).hexdigest()
        assert receipt['outputSha256'] == hashlib.sha256(target.read_bytes()).hexdigest()
        assert receipt['sourceSha256'] != receipt['outputSha256']
        assert receipt['verification']['structural']['status'] == 'passed'
    document = Document(word)
    assert 'Findings' in [paragraph.text for paragraph in document.paragraphs]
    assert document.tables[0].cell(1, 1).text == '15'
    assert any(run.bold for paragraph in document.paragraphs for run in paragraph.runs if run.text == 'verified')
    assert any(hyperlink.url == 'https://pandoc.org/' for paragraph in document.paragraphs
               for hyperlink in paragraph.hyperlinks)
    deck = Presentation(slides)
    titles = [slide.shapes.title.text for slide in deck.slides if slide.shapes.title]
    assert 'Findings' in titles and 'Next steps' in titles
    assert source.read_bytes() == stable

    source.write_text('# Refresh\n\nNew words', encoding='utf8')
    original = word.read_bytes()
    replacement = render(source, word)
    assert replacement['ok'], replacement
    assert word.read_bytes() != original
    assert 'Refresh' in inspect(word)['document']['paragraphs']


@pytest.mark.parametrize('text', [
    '![source image][picture]\n\n[picture]: file:///missing.png',
    '![network image](https://example.com/image.png)',
    '<img src="file:///missing.png" />',
    '[local resource](file:///missing.txt)',
    '[relative resource](./other.md)',
])
def test_unsupported_markdown_resources_preserve_existing_output(tmp_path, text):
    source, target = tmp_path / 'source.md', tmp_path / 'existing.docx'
    source.write_text(text, encoding='utf8')
    target.write_bytes(b'original')
    result = render(source, target)
    assert not result['ok'], result
    assert target.read_bytes() == b'original'
    assert sorted(path.name for path in tmp_path.iterdir()) == ['existing.docx', 'source.md']


def picture(format_name, size=(24, 12)):
    image = io.BytesIO()
    with Image.new('RGB', size, '#2c6a91') as graphic:
        graphic.save(image, format_name)
    return image.getvalue()


def image_markup(data, mime):
    return f'![Illustration](data:image/{mime};base64,{base64.b64encode(data).decode("ascii")})'


def test_embeds_exact_png_and_jpeg_media_in_both_native_formats(tmp_path):
    png, jpeg = picture('PNG'), picture('JPEG')
    source = tmp_path / 'illustrated.md'
    source.write_text(
        '\n\n'.join((
            '## Diagram',
            image_markup(png, 'png'),
            '## Photograph',
            image_markup(jpeg, 'jpeg'),
        )),
        encoding='utf8',
    )
    for suffix, folder in (('docx', 'word'), ('pptx', 'ppt')):
        target = tmp_path / f'illustrated.{suffix}'
        result = render(source, target)
        assert result['ok'], result
        assert inspect(target)['ok']
        with zipfile.ZipFile(target) as archive:
            media = {archive.read(path) for path in archive.namelist() if path.startswith(f'{folder}/media/')}
        assert {png, jpeg} <= media


@pytest.mark.parametrize('problem', ['mime', 'corrupt', 'dimensions', 'count'])
def test_rejects_invalid_and_unbounded_embedded_images(tmp_path, problem):
    if problem == 'mime':
        body = image_markup(picture('JPEG'), 'png')
    elif problem == 'corrupt':
        body = image_markup(b'\x89PNG\r\n\x1a\nInvalid payload', 'png')
    elif problem == 'dimensions':
        body = image_markup(picture('PNG', (2049, 1)), 'png')
    else:
        body = '\n\n'.join([image_markup(picture('PNG'), 'png')] * 9)
    source = tmp_path / 'invalid.md'
    source.write_text(body, encoding='utf8')
    target = tmp_path / 'existing.docx'
    target.write_bytes(b'prior bytes')
    result = render(source, target)
    assert not result['ok'], result
    assert target.read_bytes() == b'prior bytes'


def test_caps_single_and_total_decoded_image_bytes(tmp_path):
    def noisy_png(side):
        stream = io.BytesIO()
        data = Random(side).randbytes(side * side * 3)
        with Image.frombytes('RGB', (side, side), data) as image:
            image.save(stream, 'PNG')
        return stream.getvalue()

    source, target = tmp_path / 'large.md', tmp_path / 'existing.docx'
    target.write_bytes(b'prior bytes')
    source.write_text(image_markup(noisy_png(400), 'png'), encoding='utf8')
    result = render(source, target)
    assert not result['ok'] and '384 KiB' in result['output']

    medium = image_markup(noisy_png(300), 'png')
    source.write_text(f'{medium}\n\n{medium}', encoding='utf8')
    result = render(source, target)
    assert not result['ok'] and '512 KiB' in result['output']
    assert target.read_bytes() == b'prior bytes'


def test_tsv_numeric_identifiers_and_formula_strings(tmp_path):
    source, destination = tmp_path / 'data.tsv', tmp_path / 'data.xlsx'
    source.write_text(
        'Code\tAmount\tNotes\n001\t3.5\t=1+1\n002\t-4\t+SUM(B2)\n'
        '1234567890123456\t0\t@NAME\n000.5\t5\t-1+1\n',
        encoding='utf-8-sig',
    )
    rendered = render(source, destination)
    assert rendered['ok'], rendered
    workbook = load_workbook(destination)
    assert workbook.sheetnames == ['Data']
    sheet = workbook['Data']
    assert [sheet[f'A{i}'].value for i in range(2, 6)] == ['001', '002', '1234567890123456', '000.5']
    assert [sheet[f'B{i}'].value for i in range(2, 6)] == [3.5, -4, 0, 5]
    for row, value in enumerate(['=1+1', '+SUM(B2)', '@NAME', '-1+1'], 2):
        assert sheet[f'C{row}'].value == value
        assert sheet[f'C{row}'].data_type == 's'
    checked = inspect(destination, [{'sheet': 'Data', 'range': 'B2:B5', 'sum': 4.5}])
    assert checked['ok'], checked
    assert checked['verification']['numeric']['status'] == 'passed'
    assert checked['verification']['application']['status'] == 'not_run'


def test_reads_historical_xlsx_without_claiming_formula_recalculation(tmp_path):
    path = tmp_path / 'old.xlsx'
    workbook = Workbook()
    workbook.active.title = 'Budget'
    workbook.active.append([3])
    workbook.active.append([4])
    workbook.active.append(['=SUM(A1:A2)'])
    workbook.save(path)
    before = path.read_bytes()
    read = inspect(path, [{'sheet': 'Budget', 'range': 'A1:A2', 'sum': 7}])
    assert read['ok'], read
    assert read['document']['sheets'][0]['rows'][2][0] == '=SUM(A1:A2)'
    assert read['document']['formulaRecalculated'] is False
    assert not inspect(path, [{'sheet': 'Budget', 'range': 'A3', 'sum': 7}])['ok']
    assert path.read_bytes() == before


def test_unsafe_external_relationships_are_still_refused(tmp_path):
    source = tmp_path / 'unsafe.xlsx'
    Workbook().save(source)
    with zipfile.ZipFile(source, 'a') as archive:
        archive.writestr(
            'xl/_rels/unsafe.xml.rels',
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId99" Type="test" TargetMode="External" '
            'Target="https://example.com/remote"/></Relationships>',
        )
    original = source.read_bytes()
    result = inspect(source)
    assert not result['ok'] and 'External relationships' in result['output']
    assert source.read_bytes() == original


def test_wrong_format_large_source_and_malformed_protocol_are_rejected(tmp_path):
    source, target = tmp_path / 'source.md', tmp_path / 'native.xlsx'
    source.write_text('Markdown', encoding='utf8')
    assert not render(source, target)['ok'] and not target.exists()
    source.write_bytes(b'a' * (WORKER.MAX_SOURCE + 1))
    target = tmp_path / 'native.docx'
    assert not render(source, target)['ok'] and not target.exists()
    receipt = subprocess.run([sys.executable, str(MODULE)], input=b'{broken', capture_output=True, timeout=10)
    response = json.loads(receipt.stdout)
    assert not response['ok'] and response['code'] == 'INVALID_REQUEST'
    assert not receipt.stderr


def test_worker_no_longer_accepts_binary_mutations(tmp_path):
    source = tmp_path / 'document.docx'
    document = Document()
    document.add_paragraph('Published before this upgrade')
    document.save(source)
    before = source.read_bytes()
    assert inspect(source)['document']['paragraphs'] == ['Published before this upgrade']
    for operation in ('create', 'edit', 'inspect', 'verify'):
        assert not WORKER.handle({'operation': operation, 'source': str(source)})['ok']
    assert source.read_bytes() == before


def test_capabilities_succeeds_without_pypandoc_dependency(monkeypatch):
    original_find_spec = WORKER.find_spec

    def without_pypandoc(name, *args, **kwargs):
        if name.startswith('pypandoc'):
            return None
        return original_find_spec(name, *args, **kwargs)

    monkeypatch.setattr(WORKER, 'find_spec', without_pypandoc)
    assert not hasattr(WORKER, 'bundled_pandoc')
    result = WORKER.handle({'operation': 'capabilities', 'schemaVersion': 1})
    assert result == {'ok': True, 'available': True, 'missing': []}

    isolated = subprocess.run(
        [sys.executable, '-I', str(MODULE)],
        input=json.dumps({'operation': 'capabilities', 'schemaVersion': 1}).encode('utf-8'),
        capture_output=True,
        timeout=10,
    )
    assert isolated.returncode == 0
    assert not isolated.stderr
    assert json.loads(isolated.stdout) == {'ok': True, 'available': True, 'missing': []}


def test_chinese_rich_gfm_renders_cleanly_to_docx_and_pptx(tmp_path):
    png = picture('PNG', (32, 16))
    png_uri = f'data:image/png;base64,{base64.b64encode(png).decode("ascii")}'
    source = tmp_path / 'zh-report.md'
    source.write_text(
        '\n'.join([
            '# 项目季度汇报',
            '',
            '## 核心指标',
            '',
            '包含 **加粗结论**、*斜体说明*、***重点强调***、`内联代码`、'
            '[参考链接][DOCS] 以及 [站内锚点](#summary)。',
            '',
            '| 指标 | 数值 | 状态 |',
            '| :--- | ---: | :---: |',
            '| 完成率 | 98% | 达标 |',
            '| 响应时间 | 120ms | 优秀 |',
            '',
            '## 执行清单',
            '',
            '- 核对交付内容',
            '- 确认版本归档',
            '',
            '1. 发布正式包',
            '2. 通知团队验收',
            '',
            '> 备注：所有数据均来自本地验证结果。',
            '',
            '```python',
            'def check(a, b):',
            '    return a < b and "<tag>" in "a<tag>b"',
            '```',
            '',
            '![流程图][chart]',
            '',
            '[docs]: https://example.com/guide',
            f'[chart]: {png_uri}',
            '',
        ]),
        encoding='utf8',
    )

    word = tmp_path / 'zh-report.docx'
    slides = tmp_path / 'zh-report.pptx'

    # Also exercise isolated-mode (-I) execution via subprocess to verify sibling import.
    isolated = subprocess.run(
        [sys.executable, '-I', str(MODULE)],
        input=json.dumps({
            'operation': 'render_source',
            'schemaVersion': 1,
            'source': str(source),
            'output': str(word),
        }).encode('utf-8'),
        capture_output=True,
        timeout=15,
    )
    assert isolated.returncode == 0, isolated.stderr.decode('utf-8', errors='replace')
    word_receipt = json.loads(isolated.stdout)
    assert word_receipt['ok'], word_receipt
    word_checked = inspect(word)
    assert word_checked['ok'], word_checked
    assert '项目季度汇报' in word_checked['document']['paragraphs']
    assert '核心指标' in word_checked['document']['paragraphs']
    assert word_checked['document']['tables'][0][1] == ['完成率', '98%', '达标']

    document = Document(word)
    assert any(run.bold for p in document.paragraphs for run in p.runs if run.text == '加粗结论')
    assert any(run.italic for p in document.paragraphs for run in p.runs if run.text == '斜体说明')
    assert any(run.bold and run.italic for p in document.paragraphs for run in p.runs if run.text == '重点强调')
    assert any(
        hyperlink.url == 'https://example.com/guide'
        for p in document.paragraphs
        for hyperlink in p.hyperlinks
    )
    with zipfile.ZipFile(word) as archive:
        media = {archive.read(path) for path in archive.namelist() if path.startswith('word/media/')}
    assert png in media

    slide_receipt = render(source, slides)
    assert slide_receipt['ok'], slide_receipt
    slide_checked = inspect(slides)
    assert slide_checked['ok'], slide_checked
    deck = Presentation(slides)
    titles = [slide.shapes.title.text for slide in deck.slides if slide.shapes.title]
    assert '项目季度汇报' in titles
    assert '核心指标' in titles
    assert '执行清单' in titles
    with zipfile.ZipFile(slides) as archive:
        media = {archive.read(path) for path in archive.namelist() if path.startswith('ppt/media/')}
    assert png in media


def test_code_spans_and_math_allow_angle_brackets_while_raw_html_is_rejected(tmp_path):
    safe = tmp_path / 'safe.md'
    safe.write_text(
        '\n'.join([
            '# Code and Math',
            '',
            'Inline `<tag attr="1">` and `<script>alert(1)</script>` are literal code.',
            'Ordinary comparisons like a < b and x > y remain valid text.',
            '',
            '```html',
            '<div class="demo"><script>alert(1)</script></div>',
            '```',
            '',
            '~~~xml',
            '<img src="file:///ignored-inside-fence.png" />',
            '~~~',
        ]),
        encoding='utf8',
    )
    for suffix in ('docx', 'pptx'):
        target = tmp_path / f'safe.{suffix}'
        receipt = render(safe, target)
        assert receipt['ok'], receipt
        assert inspect(target)['ok']

    doc = Document(tmp_path / 'safe.docx')
    joined = '\n'.join(p.text for p in doc.paragraphs)
    assert '<tag attr="1">' in joined
    assert 'a < b and x > y' in joined
    assert '<div class="demo">' in joined

    for raw_html in (
        'Before <script>alert(1)</script> after',
        '<div class="box">hello</div>',
        'Link <a href="https://example.com">click</a>',
        '<!-- hidden comment -->',
        'Line<br/>break',
        'Inline `<code>` then <img src="file:///secret.png" />',
    ):
        unsafe = tmp_path / 'unsafe.md'
        target = tmp_path / 'unsafe.docx'
        unsafe.write_text(raw_html, encoding='utf8')
        result = render(unsafe, target)
        assert not result['ok'], f'Expected rejection for {raw_html!r}, got {result}'
        assert 'Raw HTML' in result['output']
        assert not target.exists()
