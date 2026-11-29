// 한글(.hwp) 시험 파일을 직접 조립해 tests/hwp-fixtures/ 에 만든다. 사용: node tools/make-hwp-fixtures.mjs
//
// 왜: 예전 한글 시험은 원 개발자 PC에만 있는 실제 .hwp 파일에 기대고 있어서, 다른 PC나 CI에서는
// 시험이 아예 돌지 않았다(감사 ST-03). 여기서 만드는 파일은 한글 프로그램 없이 HWP 5.0 공개 규격대로
// 조립한 합성 문서라 저작권·개인정보 걱정 없이 저장소에 함께 올린다.
// 각 문서에는 "무엇이 보여야 하는지" 시험이 확인할 표시 글자(END-OF-… 등)가 들어 있다.
import fs from 'node:fs';
import path from 'node:path';
import CFB from 'cfb';
import { deflateRaw, deflate } from 'pako';
import JSZip from 'jszip';

const OUT = path.resolve(import.meta.dirname, '../tests/hwp-fixtures');
fs.mkdirSync(OUT, { recursive: true });

const TAG = { PARA_HEADER: 0x42, PARA_TEXT: 0x43, CTRL_HEADER: 0x47, LIST_HEADER: 0x48, TABLE: 0x4d, SHAPE_COMPONENT: 0x4c, PICTURE: 0x55, EQEDIT: 0x58 };

function rec(tag, level, data) {
  const big = data.length >= 0xfff;
  const h = Buffer.alloc(big ? 8 : 4);
  h.writeUInt32LE(((tag & 0x3ff) | ((level & 0x3ff) << 10) | ((big ? 0xfff : data.length) << 20)) >>> 0, 0);
  if (big) h.writeUInt32LE(data.length, 4);
  return Buffer.concat([h, data]);
}
const utf16 = (s) => Buffer.from(s, 'utf16le');
const u16 = (...v) => { const b = Buffer.alloc(v.length * 2); v.forEach((x, i) => b.writeUInt16LE(x, i * 2)); return b; };
const u32 = (...v) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeUInt32LE(x >>> 0, i * 4)); return b; };
// 컨트롤 ID는 4글자를 거꾸로 담는다 ('tbl ' → 바이트 ' ','l','b','t')
const ctrlId = (id) => Buffer.from(id.split('').reverse().join(''), 'latin1');
// 본문 글자 속 확장 컨트롤 자리(16바이트): 코드, 정보 6칸, 코드
const ctrlChar = (code) => u16(code, 0, 0, 0, 0, 0, 0, code);

// 문단: parts = 글자 또는 {code, ctrl: [레코드 버퍼 생성 함수(level)]}
function para(level, ...parts) {
  const text = [];
  const ctrls = [];
  for (const p of parts) {
    // 탭은 한글 본문에서 8글자 자리를 차지하는 인라인 컨트롤이다
    if (typeof p === 'string') p.split('\t').forEach((t, i) => { if (i) text.push(ctrlChar(9)); text.push(utf16(t)); });
    else { text.push(ctrlChar(p.code)); ctrls.push(p.make(level + 1)); }
  }
  text.push(u16(13));
  const body = Buffer.concat(text);
  return Buffer.concat([rec(TAG.PARA_HEADER, level, Buffer.alloc(22)), rec(TAG.PARA_TEXT, level + 1, body), ...ctrls]);
}
const listHeader = (level, n, extra = Buffer.alloc(0)) => rec(TAG.LIST_HEADER, level, Buffer.concat([u16(n), u32(0), u16(0), extra]));

// 표: cells = [{r,c,rs,cs,text}] (text 대신 parts 로 그림 등 컨트롤도 넣을 수 있다)
const table = (rows, cols, cells) => ({
  code: 11,
  make: (lv) => Buffer.concat([
    rec(TAG.CTRL_HEADER, lv, Buffer.concat([ctrlId('tbl '), Buffer.alloc(40)])),
    rec(TAG.TABLE, lv + 1, Buffer.concat([u32(0), u16(rows, cols), Buffer.alloc(10)])),
    ...cells.flatMap((c) => [listHeader(lv + 1, 1, Buffer.concat([u16(c.c, c.r, c.cs || 1, c.rs || 1), Buffer.alloc(20)])), para(lv + 1, ...(c.parts || [c.text]))]),
  ]),
});
// 머리말·꼬리말·각주: 목록 머리 + 문단
const boxCtrl = (id, code, text) => ({
  code,
  make: (lv) => Buffer.concat([rec(TAG.CTRL_HEADER, lv, Buffer.concat([ctrlId(id), Buffer.alloc(8)])), listHeader(lv + 1, 1), para(lv + 1, text)]),
});
const equation = (script) => ({
  code: 11,
  make: (lv) => Buffer.concat([
    rec(TAG.CTRL_HEADER, lv, Buffer.concat([ctrlId('eqed'), Buffer.alloc(40)])),
    rec(TAG.EQEDIT, lv + 1, Buffer.concat([u32(0), u16(script.length), utf16(script)])),
  ]),
});
// 그림 개체: 그리기 개체(gso) 아래 그림 레코드. binId는 BinData 저장소 번호(1부터), w·h는 화면 px
const picture = (binId, w = 0, h = 0) => ({
  code: 11,
  make: (lv) => {
    // 테두리 색·굵기·속성(12) + 네 꼭짓점(32) + 자르기(16) + 안쪽 여백(8) 뒤에 그림 정보: 밝기·대비·효과(3), BinItem ID(2)
    const pic = Buffer.alloc(73);
    pic.writeUInt16LE(binId, 71);
    return Buffer.concat([
      // 개체 공통 속성: 속성, 세로·가로 위치, 너비, 높이 (HWPUNIT, 1px = 75)
      rec(TAG.CTRL_HEADER, lv, Buffer.concat([ctrlId('gso '), u32(0, 0, 0, w * 75, h * 75), Buffer.alloc(24)])),
      rec(TAG.SHAPE_COMPONENT, lv + 1, Buffer.concat([ctrlId('$pic'), ctrlId('$pic'), Buffer.alloc(40)])),
      rec(TAG.PICTURE, lv + 2, pic),
    ]);
  },
});
// 글상자: 그리기 개체 안 문단
const textBox = (text) => ({
  code: 11,
  make: (lv) => Buffer.concat([
    rec(TAG.CTRL_HEADER, lv, Buffer.concat([ctrlId('gso '), Buffer.alloc(40)])),
    rec(TAG.SHAPE_COMPONENT, lv + 1, Buffer.concat([ctrlId('$rec'), ctrlId('$rec'), Buffer.alloc(40)])),
    listHeader(lv + 2, 1), para(lv + 2, text),
  ]),
});

// 한 가지 색으로 칠한 PNG (그림 저장소 시험용). 시험은 그림의 크기·색으로 제대로 그려졌는지 본다
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function makePng(w, h, [r, g, b]) {
  const chunk = (type, data) => { const t = Buffer.concat([Buffer.from(type, 'latin1'), data]); return Buffer.concat([u32be(data.length), t, u32be(crc32(t))]); };
  const u32be = (v) => { const x = Buffer.alloc(4); x.writeUInt32BE(v >>> 0); return x; };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3);
  const ihdr = Buffer.concat([u32be(w), u32be(h), Buffer.from([8, 2, 0, 0, 0])]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', Buffer.from(deflate(raw))), chunk('IEND', Buffer.alloc(0))]);
}
const RED = makePng(40, 20, [220, 30, 30]);
const BLUE = makePng(30, 30, [30, 60, 220]);

// DocInfo: 그림 저장소 목록(BIN_DATA, 태그 0x12). 속성 1 = 문서 안에 넣은(embedding) 그림, 이어서 저장소 번호와 확장자
const docInfo = (bins) => Buffer.concat(bins.map(([file], i) => {
  const ext = path.extname(file).slice(1);
  return rec(0x12, 0, Buffer.concat([u16(1, i + 1, ext.length), utf16(ext)]));
}));

function write(name, sections, { flags = 0x1, bins = [] } = {}) {
  const compressed = !!(flags & 0x1);
  const header = Buffer.alloc(256);
  header.write('HWP Document File', 0, 'latin1');
  header.writeUInt32LE(0x05010000, 32); // 5.1.0.0
  header.writeUInt32LE(flags, 36);
  const cfb = CFB.utils.cfb_new();
  CFB.utils.cfb_add(cfb, 'FileHeader', header);
  const di = docInfo(bins);
  CFB.utils.cfb_add(cfb, 'DocInfo', compressed ? Buffer.from(deflateRaw(di)) : di);
  sections.forEach((s, i) => CFB.utils.cfb_add(cfb, `BodyText/Section${i}`, compressed ? Buffer.from(deflateRaw(s)) : s));
  bins.forEach(([file, data]) => CFB.utils.cfb_add(cfb, `BinData/${file}`, compressed ? Buffer.from(deflateRaw(data)) : data));
  const buf = Buffer.from(CFB.write(cfb, { type: 'buffer' }));
  fs.writeFileSync(path.join(OUT, name), buf);
  console.log(`${name} ${buf.length}B`);
}

// 1) 기본: 압축된 본문, 구역 2개, 줄바꿈·탭
write('basic.hwp', [
  Buffer.concat([para(0, '한글 합성 문서 첫 문단입니다.'), para(0, '줄 안에\n줄바꿈과\t탭'), para(0, '')]),
  Buffer.concat([para(0, '두 번째 구역의 문단'), para(0, 'END-OF-BASIC')]),
]);

// 2) 압축 안 한 본문
write('uncompressed.hwp', [Buffer.concat([para(0, '압축하지 않은 한글 문서'), para(0, 'END-OF-PLAIN')])], { flags: 0 });

// 3) 표: 3×3, 첫 줄 두 칸 병합, 왼쪽 열 두 줄 병합, 표 앞뒤 글자
write('table.hwp', [Buffer.concat([
  para(0, '표 앞 글자 ', table(3, 3, [
    { r: 0, c: 0, cs: 2, text: '병합된 머리칸' }, { r: 0, c: 2, text: '칸1-3' },
    { r: 1, c: 0, rs: 2, text: '세로 병합' }, { r: 1, c: 1, text: '학적팀 전화' }, { r: 1, c: 2, text: '칸2-3' },
    { r: 2, c: 1, text: '칸3-2' }, { r: 2, c: 2, text: '칸3-3' },
  ])),
  para(0, 'END-OF-TABLE'),
])]);

// 4) 머리말·꼬리말·각주·수식·글상자
write('objects.hwp', [Buffer.concat([
  para(0, boxCtrl('head', 16, '머리말 글자'), boxCtrl('foot', 16, '꼬리말 글자'), '본문 첫 문단'),
  para(0, '각주가 달린 문장', boxCtrl('fn  ', 17, '각주 내용입니다')),
  para(0, '수식: ', equation('a over b')),
  para(0, textBox('글상자 안 글자')),
  para(0, 'END-OF-OBJECTS'),
])]);

// 5) 그림: 본문 사이 그림(200×100px로 표시), 표 칸 안 그림, 못 그리는 형식(WMF), 저장소에 없는 그림 (FN-19)
write('picture.hwp', [Buffer.concat([
  para(0, '그림 앞 문단'), para(0, picture(1, 200, 100)),
  para(0, table(1, 2, [{ r: 0, c: 0, text: '표 안 그림 →' }, { r: 0, c: 1, parts: [picture(2)] }])),
  para(0, '그림 뒤 문단 END-OF-PICTURE'),
  para(0, '못 그리는 형식: ', picture(3)), para(0, '없는 그림: ', picture(9)),
])], { bins: [['BIN0001.png', RED], ['BIN0002.png', BLUE], ['BIN0003.wmf', Buffer.from('not really wmf')]] });

// 5-2) .hwpx 그림: content.hpf 목록 → BinData/image1.png
{
  const zip = new JSZip();
  zip.file('mimetype', 'application/hwp+zip', { compression: 'STORE' });
  zip.file('Contents/content.hpf', `<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="image1" href="BinData/image1.png" media-type="image/png" isEmbeded="1"/></opf:manifest></opf:package>`);
  zip.file('Contents/section0.xml', `<?xml version="1.0" encoding="UTF-8"?><hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"><hp:p><hp:run><hp:t>HWPX 그림 앞 문단</hp:t></hp:run></hp:p><hp:p><hp:run><hp:pic><hp:curSz width="15000" height="7500"/><hc:img binaryItemIDRef="image1"/></hp:pic></hp:run></hp:p><hp:p><hp:run><hp:t>END-OF-HWPX-PICTURE</hp:t></hp:run></hp:p></hs:sec>`);
  zip.file('BinData/image1.png', RED);
  // 만들 때마다 같은 바이트가 되도록 파일 시각을 고정한다
  for (const f of Object.values(zip.files)) f.date = new Date('2026-01-01T00:00:00Z');
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  fs.writeFileSync(path.join(OUT, 'picture.hwpx'), buf);
  console.log(`picture.hwpx ${buf.length}B`);
}

// 6) 큰 문서: 문단 2만 개 + 표 200개 (열기 속도 시험)
{
  const parts = [];
  for (let i = 1; i <= 20000; i++) {
    parts.push(para(0, `${i}번째 문단: 큰 한글 문서의 열기 속도를 재는 합성 문단입니다. 가나다라마바사아자차카타파하`));
    if (i % 100 === 0) parts.push(para(0, table(2, 2, [{ r: 0, c: 0, text: `표${i}` }, { r: 0, c: 1, text: 'B' }, { r: 1, c: 0, text: 'C' }, { r: 1, c: 1, text: 'D' }])));
  }
  parts.push(para(0, 'END-OF-BIG'));
  write('big.hwp', [Buffer.concat(parts)]);
}

// 7) 열 수 없는 문서: 암호·배포용·DRM 표시, 깨진 파일
const one = [para(0, '열리면 안 되는 문서')];
write('encrypted.hwp', [Buffer.concat(one)], { flags: 0x1 | 0x2 });
write('distribution.hwp', [Buffer.concat(one)], { flags: 0x1 | 0x4 });
write('drm.hwp', [Buffer.concat(one)], { flags: 0x1 | 0x10 });
{
  // 본문이 중간에서 잘린 문서: 읽을 수 있는 데까지라도 보여야 한다
  const s = Buffer.concat([para(0, '잘리기 전 문단 END-OF-TRUNCATED'), para(0, '이 문단은 잘려 나간다. '.repeat(50))]);
  write('truncated-body.hwp', [s.subarray(0, s.length - 300)], { flags: 0 });
}
// 한글 파일이 아닌 쓰레기 바이트 (항상 같은 내용이 되게 간단한 난수열로)
{
  const g = Buffer.alloc(5000);
  let x = 12345;
  for (let i = 0; i < g.length; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; g[i] = x >> 16; }
  fs.writeFileSync(path.join(OUT, 'garbage.hwp'), g);
  console.log('garbage.hwp 5000B');
}
