import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../src/ui/App';
import { createApp } from '../src/app/createApp';
import { collapseSettings } from '../src/ui/panelBehavior';

function render() {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  const html = renderToStaticMarkup(createElement(App, createApp('simulation')));
  const panel = html.slice(html.indexOf('id="audio-settings"'), html.indexOf('class="service-picker"'));
  const start = panel.indexOf('<details id="audio-details"');
  const end = panel.indexOf('</details>', start) + '</details>'.length;
  return { details: panel.slice(start, end), main: panel.slice(0, start) + panel.slice(end) };
}
afterEach(() => vi.unstubAllGlobals());

it('よく使う項目は音声検知欄に常に表示し、補助操作は閉じた詳細へ置く', () => {
  const { details, main } = render();
  expect(details.match(/^<details[^>]*>/)?.[0]).not.toContain('open');
  for (const text of ['<label>検知モード', '<label>音量しきい値', '<label>継続時間（ms）', '>この設定を保存</button>', '>しきい値を測定・提案</button>']) {
    expect(main).toContain(text); expect(details).not.toContain(text);
  }
  for (const text of ['検知継続時間の自動補正', 'この動画・機種の設定を復元', 'この音検知設定をすべての曲に適用']) {
    expect(details).toContain(text); expect(main).not.toContain(text);
  }
});
it('閉じたままでも自動補正のON/OFFが見出しで分かる', () => {
  expect(render().details).toMatch(/<summary>詳細（自動補正ON/);
});
it('検知開始時の収納対象に詳細も含める', () => {
  const querySelectorAll = vi.fn((_selector: string) => []);
  collapseSettings({ querySelectorAll } as unknown as Document);
  expect(querySelectorAll.mock.calls[0]![0]).toContain('#audio-settings details');
});
