# test-files

한글 시험의 기본 파일은 `tests/hwp-fixtures/`에 합성 문서로 들어 있어서, 이 폴더가 비어 있어도 시험이 돕니다.
(다시 만들기: `node tools/make-hwp-fixtures.mjs`)

여기에 내 실제 문서(.hwp)를 넣어 두면 시험(`python3 tests/make-fixtures.py` → `node tests/run.mjs HWP`)에 "개인 샘플"로 같이 쓰입니다.
개인 문서가 들어갈 수 있으므로 이 폴더의 파일은 Git에 올라가지 않습니다(`.gitignore`).
