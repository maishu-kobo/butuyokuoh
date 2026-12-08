import { switchUiVersion } from './helpers/ui-version';
import { expect, test, type Locator, type Page } from '@playwright/test';
import Database from 'better-sqlite3';

const origin = 'http://localhost:3107';
const headers = {Origin: origin};
const screens = [
  {label: 'phone', width: 390, height: 844},
  {label: 'desktop', width: 1440, height: 900},
] as const;
const folded = '編集・価格履歴・購入済み操作';

test.beforeEach(async ({page}) => {
  await page.clock.setFixedTime(new Date('2026-12-08T03:00:00Z'));
});

async function member(page: Page) {
  const response = await page.request.post('/api/auth/register', {
    data: {email: `detail-${crypto.randomUUID()}@example.test`, password: 'test-password'},
  });
  expect(response.ok()).toBeTruthy();
}
async function item(page: Page, name: string, fields: Record<string, unknown> = {}) {
  const response = await page.request.post('/api/items', {
    headers, data: {manual: true, name, price: 1200, priority: 3, ...fields},
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json() as Promise<{id: number}>;
}
async function rows(page: Page) {
  return (await (await page.request.get('/api/items')).json()) as {id: number; name: string; priority: number}[];
}
async function purchasedIds(page: Page) {
  const body = await (await page.request.get('/api/purchased')).json();
  return (body.items as {id: number}[]).map(entry => entry.id).sort((a, b) => a - b);
}
async function openDetail(page: Page, name: string) {
  await page.goto('/design');
  await expect(page.getByRole('heading', {name: 'ほしいものリスト', exact: true})).toBeVisible();
  // 開発サーバだけに出る左下のバッジが、スマホ幅でシート下端の操作に重なる。
  await page.addStyleTag({content: 'nextjs-portal { display: none; }'});
  await page.getByRole('button', {name: name + 'の詳細', exact: true}).click();
  const detail = page.getByRole('dialog', {name: '商品と販売候補'});
  await expect(detail).toBeVisible();
  return detail;
}
// 画面の記録に操作の周りが入るよう、中央へ寄せてから押す。
async function press(detail: Locator, name: string) {
  const button = detail.getByRole('button', {name, exact: true});
  await button.evaluate(element => element.scrollIntoView({block: 'center'}));
  await button.click();
}
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
}
// 写真から登録した商品と同じ形（origin = 'photo' の比較グループに2店舗）を作る。
async function photoGroup(page: Page, {names = ['読書灯 電球色', '読書灯 昼白色'], stores = ['テスト店A', 'テスト店B'], firstNotes = ''} = {}) {
  const first = await item(page, names[0], {price: 3000, ...(firstNotes ? {notes: firstNotes} : {})});
  // 安い方が代表の店になり、価格推移・編集フォームの対象になる。
  const second = await item(page, names[1], {price: 2500, notes: '写真から登録した確認用のメモ'});
  const group = await (await page.request.post('/api/comparison-groups', {headers, data: {name: '写真の読書灯'}})).json();
  for (const entry of [first, second]) {
    expect((await page.request.patch(`/api/items/${entry.id}`, {headers, data: {comparison_group_id: group.id}})).ok()).toBeTruthy();
  }
  const db = new Database(process.env.E2E_DB_PATH!);
  db.prepare("UPDATE comparison_groups SET origin = 'photo' WHERE id = ?").run(group.id);
  db.prepare('UPDATE items SET source_name = ? WHERE id = ?').run(stores[0], first.id);
  db.prepare('UPDATE items SET source_name = ? WHERE id = ?').run(stores[1], second.id);
  db.close();
  return {first, second, groupId: group.id as number};
}

for (const screen of screens) {
  test(`a single product opens as one panel with direct edit, price history and purchase on ${screen.label}`, async ({page}, info) => {
    await page.setViewportSize({width: screen.width, height: screen.height});
    await member(page);
    const name = '統合確認の読書灯';
    const notes = '机の左側に置く確認用のメモ';
    const saved = await item(page, name, {price: 2800, notes, image_url: '/demo/wishlist.svg', planned_purchase_date: '2027-02-03'});
    const detail = await openDetail(page, name);

    // 開閉なしで、商品の概要は一度だけ。
    await expect(detail.getByText(folded)).toHaveCount(0);
    await expect(detail.getByText(name, {exact: true})).toHaveCount(1);
    await expect(detail.getByText(notes, {exact: true})).toHaveCount(1);
    await expect(detail.locator('img')).toHaveCount(1);
    await expect(detail.getByRole('button', {name: /購入時期/})).toBeVisible();
    await expect(detail.getByRole('heading', {name: '販売候補', exact: true})).toBeVisible();
    for (const action of ['価格推移', '編集', '購入済みにする', '削除']) {
      await expect(detail.getByRole('button', {name: action, exact: true})).toBeVisible();
    }
    // 優先度は概要に一度だけ。販売候補と操作の間に、別カードの名残の空段を作らない。
    await expect(detail.getByText('優先度 普通', {exact: true})).toHaveCount(1);
    await expect(detail.getByText('普通', {exact: true})).toHaveCount(0);
    const lastOffer = (await detail.getByRole('listitem').last().boundingBox())!;
    const edit = (await detail.getByRole('button', {name: '編集', exact: true}).boundingBox())!;
    expect(edit.y - (lastOffer.y + lastOffer.height)).toBeLessThanOrEqual(32);
    await fits(page);
    await page.screenshot({path: info.outputPath(`single-${screen.label}.png`), animations: 'disabled'});
    await detail.getByRole('button', {name: '編集', exact: true}).evaluate(element => element.scrollIntoView({block: 'center'}));
    await page.screenshot({path: info.outputPath(`single-actions-${screen.label}.png`), animations: 'disabled'});

    const history = page.waitForResponse(response => response.url().endsWith(`/api/items/${saved.id}/price-history`));
    await press(detail, '価格推移');
    expect((await history).ok()).toBeTruthy();
    await press(detail, '価格推移');

    await press(detail, '編集');
    await expect(detail.getByPlaceholder('商品名', {exact: true})).toHaveValue(name);
    await detail.getByRole('button', {name: '保存', exact: true}).scrollIntoViewIfNeeded();
    await page.screenshot({path: info.outputPath(`single-edit-${screen.label}.png`), animations: 'disabled'});
    await detail.getByPlaceholder('商品名', {exact: true}).fill('統合確認の読書灯 改');
    await press(detail, '保存');
    await expect(detail.getByText('統合確認の読書灯 改', {exact: true})).toHaveCount(1);
    expect((await rows(page)).find(entry => entry.id === saved.id)!.name).toBe('統合確認の読書灯 改');

    await press(detail, '購入済みにする');
    await expect(detail.getByText('この商品はリストから移動しました。')).toBeVisible();
    expect(await purchasedIds(page)).toEqual([saved.id]);
  });

  test(`a photo group keeps shop choice, group edit and per-shop purchase in one panel on ${screen.label}`, async ({page}, info) => {
    await page.setViewportSize({width: screen.width, height: screen.height});
    await member(page);
    const {first, second, groupId} = await photoGroup(page);
    const detail = await openDetail(page, '写真の読書灯');

    await expect(detail.getByText(folded)).toHaveCount(0);
    await expect(detail.getByText('写真の読書灯', {exact: true})).toHaveCount(1);
    await expect(detail.getByText('写真から登録した確認用のメモ', {exact: true})).toHaveCount(1);
    const shopA = detail.getByRole('listitem').filter({hasText: 'テスト店A'});
    const shopB = detail.getByRole('listitem').filter({hasText: 'テスト店B'});
    await expect(detail.getByRole('listitem')).toHaveCount(2);
    await expect(shopA.getByText('¥3,000', {exact: true})).toBeVisible();
    await expect(shopB.getByText('最安 ¥2,500', {exact: true})).toBeVisible();
    for (const shop of ['テスト店A', 'テスト店B']) {
      await expect(detail.getByRole('button', {name: shop + 'で購入済みにする', exact: true})).toBeVisible();
      await expect(detail.getByRole('button', {name: shop + 'の候補を削除', exact: true})).toBeVisible();
    }
    await expect(detail.getByRole('button', {name: '価格推移', exact: true})).toBeVisible();
    await expect(detail.getByRole('button', {name: '編集', exact: true})).toBeVisible();
    await fits(page);
    await page.screenshot({path: info.outputPath(`group-${screen.label}.png`), animations: 'disabled'});
    await detail.getByRole('button', {name: '編集', exact: true}).evaluate(element => element.scrollIntoView({block: 'center'}));
    await page.screenshot({path: info.outputPath(`group-actions-${screen.label}.png`), animations: 'disabled'});

    // 予算に使う店を選ぶ従来の操作。
    await press(detail, 'テスト店Aを予算に使う');
    await expect(detail.getByRole('button', {name: 'テスト店Aを予算に使う', exact: true})).toHaveAttribute('aria-pressed', 'true');
    const groups = await (await page.request.get('/api/comparison-groups')).json();
    expect(groups.find((entry: {id: number}) => entry.id === groupId).budget_item_id).toBe(first.id);

    // 予算に高い方の店を選んでも、価格推移と編集は従来どおり代表（最安）の店が対象。画面にもその店を示す。
    await expect(detail.getByText('¥3,000', {exact: true}).first()).toBeVisible();
    await expect(detail.getByRole('note')).toHaveText('価格推移と編集の対象は、代表の店「テスト店B」（¥2,500）です。');
    await expect(shopB.getByText('代表', {exact: true})).toBeVisible();
    await expect(shopA.getByText('代表', {exact: true})).toHaveCount(0);
    await expect(detail.getByText('合計に含まない')).toHaveCount(0);
    const history = page.waitForResponse(response => /\/api\/items\/\d+\/price-history$/.test(response.url()));
    await press(detail, '価格推移');
    expect(Number((await history).url().match(/items\/(\d+)\//)![1])).toBe(second.id);
    await press(detail, '価格推移');

    // 編集フォームも代表の店の値。優先度は、これまでどおり全店舗に届く。
    await press(detail, '編集');
    await expect(detail.getByPlaceholder('商品名', {exact: true})).toHaveValue('読書灯 昼白色');
    await expect(detail.getByPlaceholder('価格', {exact: true})).toHaveValue('2500');
    await detail.getByRole('combobox').first().selectOption('1');
    await press(detail, '保存');
    await expect(detail.getByRole('button', {name: 'キャンセル', exact: true})).toHaveCount(0);
    expect((await rows(page)).filter(entry => [first.id, second.id].includes(entry.id)).map(entry => entry.priority)).toEqual([1, 1]);

    // 購入済みは選んだ1店舗だけ。購入後も同じ一枚で残りの店を操作できる。
    await press(detail, 'テスト店Aで購入済みにする');
    await expect(shopA.getByText('購入済み', {exact: true})).toBeVisible();
    expect(await purchasedIds(page)).toEqual([first.id]);
    await expect(detail.getByText('写真の読書灯', {exact: true})).toHaveCount(1);
    await expect(detail.getByRole('button', {name: 'テスト店Aで購入済みにする', exact: true})).toHaveCount(0);
    await expect(detail.getByRole('button', {name: /を予算に使う$/})).toHaveCount(0);
    await expect(detail.getByRole('button', {name: 'テスト店Bで購入済みにする', exact: true})).toBeVisible();
    await fits(page);
    await page.screenshot({path: info.outputPath(`group-purchased-${screen.label}.png`), animations: 'disabled'});

    await press(detail, 'テスト店Bの候補を削除');
    await expect(detail.getByText('この商品はリストから移動しました。')).toBeVisible();
    expect((await rows(page)).map(entry => entry.id)).not.toContain(second.id);
    expect(await purchasedIds(page)).toEqual([first.id]);
  });
}

test('deleting from the photo group panel removes every shop of that product only', async ({page}) => {
  await member(page);
  const other = await item(page, '残す商品');
  await photoGroup(page);
  const detail = await openDetail(page, '写真の読書灯');
  await press(detail, '削除');
  await expect(detail.getByText('この商品はリストから移動しました。')).toBeVisible();
  expect((await rows(page)).map(entry => entry.id)).toEqual([other.id]);
});

test('same-named shops stay distinguishable and both notes say which shop they belong to', async ({page}) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await member(page);
  const {first, second} = await photoGroup(page, {
    names: ['同じ名前の読書灯', '同じ名前の読書灯'], stores: ['テスト店', 'テスト店'], firstNotes: '高い方の店のメモ',
  });
  const detail = await openDetail(page, '写真の読書灯');
  await press(detail, 'テスト店（¥3,000）を予算に使う');
  await expect(detail.getByRole('button', {name: 'テスト店（¥3,000）を予算に使う', exact: true})).toHaveAttribute('aria-pressed', 'true');
  await expect(detail.getByRole('note')).toHaveText('価格推移と編集の対象は、代表の店「テスト店」（¥2,500）です。');
  const representative = detail.getByRole('listitem').filter({hasText: '代表'});
  await expect(representative).toHaveCount(1);
  await expect(representative.getByText('最安 ¥2,500', {exact: true})).toBeVisible();
  // 予算の店と代表の店でメモが違うときは、どちらの店のメモかを添える。
  await expect(detail.getByText('テスト店（¥3,000）のメモ', {exact: true})).toBeVisible();
  await expect(detail.getByText('テスト店（¥2,500・代表）のメモ', {exact: true})).toBeVisible();
  const history = page.waitForResponse(response => /\/api\/items\/\d+\/price-history$/.test(response.url()));
  await press(detail, '価格推移');
  expect(Number((await history).url().match(/items\/(\d+)\//)![1])).toBe(second.id);
  await press(detail, 'テスト店（¥3,000）で購入済みにする');
  await expect(detail.getByRole('listitem').filter({hasText: '¥3,000'}).getByText('購入済み', {exact: true})).toBeVisible();
  expect(await purchasedIds(page)).toEqual([first.id]);
  expect(errors).toEqual([]);
});

for (const failure of ['network', 'http'] as const) {
  test(`a failed shop purchase (${failure}) is reported in the panel and can be retried`, async ({page}) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await member(page);
    const {first} = await photoGroup(page);
    const detail = await openDetail(page, '写真の読書灯');
    await page.route(`**/api/items/${first.id}`, route => route.request().method() !== 'PATCH' ? route.continue()
      : failure === 'network' ? route.abort() : route.fulfill({status: 500, json: {error: 'テスト用の失敗'}}));
    await press(detail, 'テスト店Aで購入済みにする');
    await expect(detail.getByRole('alert')).toHaveText('購入済みにできませんでした。もう一度お試しください。');
    expect(await purchasedIds(page)).toEqual([]);
    await page.unroute(`**/api/items/${first.id}`);
    await press(detail, 'テスト店Aで購入済みにする');
    await expect(detail.getByRole('listitem').filter({hasText: 'テスト店A'}).getByText('購入済み', {exact: true})).toBeVisible();
    await expect(detail.getByRole('alert')).toHaveCount(0);
    expect(await purchasedIds(page)).toEqual([first.id]);
    expect(errors).toEqual([]);
  });
}

test('a partly failed group delete reloads only after every request ends, reports the rest and can be retried', async ({page}) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await member(page);
  const {first, second} = await photoGroup(page);
  const detail = await openDetail(page, '写真の読書灯');
  let slowEnded = false;
  let reloadedEarly = false;
  // 片方の店を遅らせてから切断し、もう一方は成功させる。
  await page.route(`**/api/items/${first.id}`, async route => {
    if (route.request().method() !== 'DELETE') return route.continue();
    await new Promise(resolve => setTimeout(resolve, 600));
    slowEnded = true;
    await route.abort();
  });
  page.on('request', request => {
    if (request.method() === 'GET' && /\/api\/items(\?|$)/.test(request.url()) && !slowEnded) reloadedEarly = true;
  });
  await press(detail, '削除');
  await expect(detail.getByRole('alert')).toHaveText('2件のうち1件を削除できませんでした。残りをもう一度お試しください。');
  expect(reloadedEarly).toBe(false);
  expect((await rows(page)).map(entry => entry.id)).toEqual([first.id]);
  expect((await rows(page)).map(entry => entry.id)).not.toContain(second.id);
  // 残った1店は単品の行に変わる。失敗の表示は残したまま、その行から続きを操作できる。
  await expect(detail.getByText('この商品はリストから移動しました。')).toBeVisible();
  await page.unroute(`**/api/items/${first.id}`);
  await press(detail, '商品と販売候補を閉じる');
  await page.getByRole('button', {name: '読書灯 電球色の詳細', exact: true}).click();
  await expect(detail.getByRole('alert')).toHaveCount(0);
  await press(detail, '削除');
  await expect(detail.getByText('この商品はリストから移動しました。')).toBeVisible();
  expect(await rows(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test('a failure that arrives after switching products stays out of the other product and of a reopened panel', async ({page}) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({width: 1440, height: 900});
  await member(page);
  await item(page, '別の商品');
  const {first} = await photoGroup(page);
  const detail = await openDetail(page, '写真の読書灯');
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => {release = resolve;});
  await page.route(`**/api/items/${first.id}`, async route => {
    if (route.request().method() !== 'PATCH') return route.continue();
    await held;
    await route.fulfill({status: 500, json: {error: 'テスト用の失敗'}});
  });
  const sent = page.waitForRequest(request => request.method() === 'PATCH' && request.url().endsWith(`/api/items/${first.id}`));
  await press(detail, 'テスト店Aで購入済みにする');
  await sent;
  // 保留中に、PCでは開いたまま別の商品へ切り替えられる。
  await page.getByRole('button', {name: '別の商品の詳細', exact: true}).click();
  await expect(detail.getByRole('heading', {name: '別の商品', exact: true})).toBeVisible();
  const reloaded = page.waitForResponse(response => response.request().method() === 'GET' && /\/api\/items(\?|$)/.test(response.url()));
  release();
  await reloaded;
  await expect(detail.getByRole('heading', {name: '別の商品', exact: true})).toBeVisible();
  await expect(detail.getByRole('alert')).toHaveCount(0);
  // 元の商品を開き直しても、閉じた後に届いた古い失敗は出さない。
  await page.getByRole('button', {name: '写真の読書灯の詳細', exact: true}).click();
  await expect(detail.getByRole('heading', {name: '写真の読書灯', exact: true})).toBeVisible();
  await expect(detail.getByRole('alert')).toHaveCount(0);
  expect(await purchasedIds(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test('the legacy card still shows its own image, name, notes and actions', async ({page}) => {
  await member(page);
  const name = '旧表示を確認する傘';
  await item(page, name, {notes: '旧表示でも読めるメモ', image_url: '/demo/wishlist.svg'});
  await page.goto('/design');
  await expect(page.getByRole('heading', {name: 'ほしいものリスト', exact: true})).toBeVisible();
  await switchUiVersion(page);
  await expect(page.getByRole('heading', {name, exact: true})).toBeVisible();
  await expect(page.getByRole('img', {name, exact: true})).toBeVisible();
  await expect(page.getByText('旧表示でも読めるメモ', {exact: true})).toBeVisible();
  await expect(page.getByText('¥1,200', {exact: true}).first()).toBeVisible();
  for (const action of ['価格推移', '編集', '購入済みにする', '削除']) {
    await expect(page.getByRole('button', {name: action, exact: true})).toBeVisible();
  }
});
