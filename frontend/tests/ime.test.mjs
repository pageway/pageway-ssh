import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

function loadCompositionHelper() {
  const source = readFileSync(new URL('../node_modules/@xterm/xterm/src/browser/input/CompositionHelper.ts', import.meta.url), 'utf8');
  const javascript = stripTypeScriptTypes(source
    .replace(/^import .*;\n/gm, '')
    .replace(/@(?:IBufferService|IOptionsService|ICoreService|IRenderService) /g, '')
    .replace('export class CompositionHelper', 'class CompositionHelper'), { mode: 'transform' });
  const module = { exports: {} };
  runInNewContext(`${javascript}\nmodule.exports = { CompositionHelper };`, {
    module,
    exports: module.exports,
    C0: { DEL: '\x7f' },
    setTimeout,
  });
  return module.exports.CompositionHelper;
}

function fixture() {
  const CompositionHelper = loadCompositionHelper();
  const sent = [];
  const textarea = { value: '', style: {}, selectionStart: 0, selectionEnd: 0 };
  const view = { style: {}, classList: { add() {}, remove() {} }, textContent: '' };
  const helper = new CompositionHelper(
    textarea,
    view,
    { buffer: { isCursorInViewport: false } },
    { rawOptions: {} },
    { triggerDataEvent(value) { sent.push(value); } },
    {},
  );
  return { helper, sent, textarea };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 10));

test('Microsoft Pinyin whole-value replacement emits the complete committed string only', async () => {
  const { helper, sent, textarea } = fixture();
  textarea.value = '-------- ';
  textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
  helper.compositionstart();
  helper.compositionupdate({ data: 'z' });
  textarea.value += 'z';
  await tick();
  helper.compositionupdate({ data: 'zhong' });
  textarea.value = 'zhong';
  await tick();
  helper.compositionend({ data: '中文测试' });
  textarea.value = '中文测试';
  await tick();
  assert.deepEqual(sent, ['中文测试']);
});

test('cancelled composition emits nothing', async () => {
  const { helper, sent, textarea } = fixture();
  helper.compositionstart();
  helper.compositionupdate({ data: 'z' });
  textarea.value = 'z';
  await tick();
  helper.compositionend({ data: '' });
  textarea.value = '';
  await tick();
  assert.deepEqual(sent, []);
});
