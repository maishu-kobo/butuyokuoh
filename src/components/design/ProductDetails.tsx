'use client';

import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { ArrowUpRight, CalendarDays, Check } from 'lucide-react';
import { apiFetch } from '@/lib/api-fetch';
import { formatYen } from '@/lib/capture/list-card';
import { photoGroupDeleteIds, photoShopDeleteIds } from '@/lib/capture/photo-group-actions';
import { formatListTimestamp, offersPriceRefresh } from '@/lib/capture/photo-card-view';
import { linkableHttpUrl } from '@/lib/http-url';
import { amountText, type ReviewProduct } from '@/lib/design-home';
import { priorityNames, rankItem } from '@/lib/design-rank';
import type { Category, ComparisonGroup, Item } from '@/types';
import ItemCard from '../ItemCard';
import { ProductPicture } from './ProductLayouts';
import { purchaseTiming, purchaseTimingLabel } from '@/lib/purchase-timing';

const priceText = (item: Item) => item.current_price == null ? '価格未取得' : formatYen(item.current_price);

interface PanelProps {
  groups: ComparisonGroup[]; categories: Category[];
  onReload: () => Promise<void>; onDelete: (id: number) => void; onDate: (item: Item, trigger: HTMLButtonElement) => void;
}

// 失敗の文面は、開いたパネル1回ごとに持つ（呼び出し側が開くたびに key を変える）。
// 一部の店だけ消えて商品の形が変わっても同じパネルに残し、閉じた後に届いた古い結果は別の商品へ出さない。
export default function ProductDetails({ product, ...panel }: PanelProps & { product: ReviewProduct | undefined }) {
  const [error, setError] = useState('');
  return product ? <Details key={product.key} product={product} error={error} onError={setError} {...panel} />
    : <>{error && <p role="alert" className="review-detail-error">{error}</p>}<p>この商品はリストから移動しました。</p></>;
}

function Details({ product, groups, categories, error, onError: setError, onReload, onDelete, onDate }: PanelProps & {
  product: ReviewProduct; error: string; onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const { active, row, face } = product;
  const group = row.kind === 'photo' ? groups.find(g => g.id === row.groupId) : null;
  const hasPurchasedOffer = product.offers.some(item => item.is_purchased);
  const shops = row.kind === 'photo' ? row.shops : [];
  const memberIds = shops.map(shop => shop.itemId);
  // 2店舗以上の写真商品は、購入済みと削除を店ごとに選ぶ（旧UIのショップ一覧と同じ対象）。
  const severalShops = shops.length >= 2;
  const storeOf = (item: Item) => item.source_name || item.source;
  // 同じ店名が並ぶときは価格を添えて、どの候補かを区別できるようにする。
  const labelOf = (item: Item, mark = '') => {
    const hints = [product.offers.some(other => other.id !== item.id && storeOf(other) === storeOf(item)) ? priceText(item) : '', mark].filter(Boolean);
    return storeOf(item) + (hints.length ? '（' + hints.join('・') + '）' : '');
  };
  // 価格推移と編集は代表の店が対象。予算に使う店と違うことがあるので、メモも店を添えて両方出す。
  const notes = [active, face].filter((item, index, list) => !!item.notes && list.findIndex(other => other.notes === item.notes) === index);

  async function countOffer(id: number | null) {
    if (row.kind !== 'photo' || busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await apiFetch('/api/comparison-groups/'+row.groupId, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({budgetItemId:id}),
      }, {notifyError:false});
      if (!response.ok) throw new Error();
      await onReload();
    } catch {
      setError('販売候補を変更できませんでした。もう一度お試しください。');
    } finally { setBusy(false); }
  }

  // 通信の切断も HTTP の失敗も同じ失敗として数える。全件が終わってから一覧を読み直し、結果をこの欄に出す。
  async function change(ids: number[], init: RequestInit, verb: string) {
    if (busy || !ids.length) return;
    setBusy(true);
    setError('');
    try {
      const results = await Promise.all(ids.map(id =>
        apiFetch('/api/items/'+id, init, {notifyError:false}).then(response => response.ok, () => false)));
      const failed = results.filter(ok => !ok).length;
      if (failed) setError(ids.length > 1 && failed < ids.length
        ? `${ids.length}件のうち${failed}件を${verb}できませんでした。残りをもう一度お試しください。`
        : `${verb}できませんでした。もう一度お試しください。`);
      await onReload();
    } catch {
      setError('最新の状態を読み込めませんでした。画面を読み込み直してください。');
    } finally { setBusy(false); }
  }
  const purchase = (id: number) => change([id], {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({is_purchased:true}),
  }, '購入済みに');
  const remove = (ids: number[]) => change(ids, {method:'DELETE'}, '削除');

  return <div className="review-details">
    <div className="review-detail-head">
      <div className="review-detail-photo"><ProductPicture product={product} /></div>
      <div><small>{active.category_name || '未分類'}<span>優先度 {priorityNames[rankItem(product).priority]}</span></small>
        <h4>{product.name}</h4><strong>{amountText(active)}</strong></div>
    </div>
    {notes.map(item => <p className="review-detail-note" key={item.id}>
      {notes.length > 1 && <small>{labelOf(item, item.id === face.id ? '代表' : '')}のメモ</small>}{item.notes}</p>)}
    <button type="button" className="review-detail-date" onClick={e => onDate(active,e.currentTarget)}>
      <CalendarDays size={18} /><span>購入時期</span><strong>{purchaseTimingLabel(purchaseTiming(active))}</strong>
    </button>
    <div className="review-offer-heading"><h4>販売候補</h4><span>{product.offers.length}件</span></div>
    <ul className="review-offers">{product.offers.map(item => {
      const url = linkableHttpUrl(item.url);
      const included = item.countsInTotal !== false;
      const label = labelOf(item);
      const shop = shops.find(entry => entry.itemId === item.id);
      const fetched = formatListTimestamp(shop?.fetchedAt);
      const lowest = severalShops && shop?.price != null && shop.price === (row.kind === 'photo' ? row.minPrice : null);
      return <li key={item.id}>
        <div><strong>{storeOf(item)}{severalShops && item.id === face.id && <small className="review-offer-face">代表</small>}</strong>
          <span>{lowest && <small>最安 </small>}{priceText(item)}</span></div>
        {severalShops && (item.name !== product.name || fetched) && <p className="review-offer-note">
          {item.name !== product.name && <span>{item.name}</span>}{fetched && <span>{fetched}</span>}</p>}
        <div>{url && <a href={url} target="_blank" rel="noopener noreferrer">販売ページ <ArrowUpRight size={13} /></a>}
          {item.is_purchased ? <small>購入済み</small> : row.kind === 'photo' && !hasPurchasedOffer && (
            <button type="button" aria-pressed={included} disabled={busy}
              aria-label={label+'を予算に使う'} onClick={() => void countOffer(item.id)}>
              {included && <Check size={13} aria-hidden />}{included ? '予算に計上中' : 'この店を選ぶ'}
            </button>
          )}
        </div>
        {severalShops && <div className="review-offer-actions">
          {!item.is_purchased && <button type="button" disabled={busy} aria-label={label+'で購入済みにする'}
            onClick={() => void purchase(item.id)}>購入済みにする</button>}
          <button type="button" disabled={busy} aria-label={label+'の候補を削除'}
            onClick={() => void remove(photoShopDeleteIds(memberIds, item.id))}>削除</button>
        </div>}
      </li>;
    })}</ul>
    {row.kind === 'photo' && group?.budget_item_id != null && !hasPurchasedOffer && <Button type="button" variant="ghost"
      label="自動（最安）に戻す" className="review-text-action" isDisabled={busy} onClick={() => void countOffer(null)} />}
    {error && <p role="alert" className="review-detail-error">{error}</p>}
    <div className="review-item-actions" inert={busy}>
      {severalShops && <p role="note" className="review-target-note">
        価格推移と編集の対象は、代表の店「{storeOf(face)}」（{priceText(face)}）です。</p>}
      {row.kind === 'photo'
        // 予算に使う店は販売候補の行で示す。代表の店の「合計に含まない」は、複数店舗では出さない。
        ? <ItemCard embedded item={severalShops ? {...face, totalLabel: null} : face} categories={categories} comparisonGroups={groups} onUpdate={onReload}
            onDelete={id => void remove(photoGroupDeleteIds(memberIds, id))} groupMemberIds={memberIds}
            offerPriceRefresh={offersPriceRefresh(shops.length)} shopCount={shops.length} />
        : <ItemCard embedded item={face} categories={categories} comparisonGroups={groups} onUpdate={onReload} onDelete={onDelete} />}
    </div>
  </div>;
}
