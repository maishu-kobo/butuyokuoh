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
import type { Category, ComparisonGroup, Item } from '@/types';
import ItemCard from '../ItemCard';
import { ProductPicture } from './ProductLayouts';
import { purchaseTiming, purchaseTimingLabel } from '@/lib/purchase-timing';

export default function ProductDetails({ product, groups, categories, onReload, onDelete, onDate }: {
  product: ReviewProduct; groups: ComparisonGroup[]; categories: Category[];
  onReload: () => Promise<void>; onDelete: (id: number) => void; onDate: (item: Item, trigger: HTMLButtonElement) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { active, row, face } = product;
  const group = row.kind === 'photo' ? groups.find(g => g.id === row.groupId) : null;
  const hasPurchasedOffer = product.offers.some(item => item.is_purchased);
  const shops = row.kind === 'photo' ? row.shops : [];
  const memberIds = shops.map(shop => shop.itemId);
  // 2店舗以上の写真商品は、購入済みと削除を店ごとに選ぶ（旧UIのショップ一覧と同じ対象）。
  const severalShops = shops.length >= 2;
  // 編集フォームが扱うのは代表の店のメモ。予算に使う店と違っても、どちらも一度ずつ読めるようにする。
  const notes = [...new Set([active.notes, face.notes].filter((note): note is string => !!note))];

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

  // 失敗の通知は apiFetch に任せ、途中まで進んだ場合も一覧を読み直す。
  async function change(ids: number[], init: RequestInit) {
    if (busy || !ids.length) return;
    setBusy(true);
    setError('');
    try {
      await Promise.all(ids.map(id => apiFetch('/api/items/'+id, init)));
    } finally {
      try { await onReload(); } finally { setBusy(false); }
    }
  }
  const purchase = (id: number) => change([id], {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({is_purchased:true}),
  });
  const remove = (ids: number[]) => change(ids, {method:'DELETE'});

  return <div className="review-details">
    <div className="review-detail-head">
      <div className="review-detail-photo"><ProductPicture product={product} /></div>
      <div><small>{active.category_name || '未分類'}</small><h4>{product.name}</h4><strong>{amountText(active)}</strong></div>
    </div>
    {notes.map(note => <p className="review-detail-note" key={note}>{note}</p>)}
    <button type="button" className="review-detail-date" onClick={e => onDate(active,e.currentTarget)}>
      <CalendarDays size={18} /><span>購入時期</span><strong>{purchaseTimingLabel(purchaseTiming(active))}</strong>
    </button>
    <div className="review-offer-heading"><h4>販売候補</h4><span>{product.offers.length}件</span></div>
    <ul className="review-offers">{product.offers.map(item => {
      const url = linkableHttpUrl(item.url);
      const included = item.countsInTotal !== false;
      const store = item.source_name || item.source;
      const shop = shops.find(entry => entry.itemId === item.id);
      const fetched = formatListTimestamp(shop?.fetchedAt);
      const lowest = severalShops && shop?.price != null && shop.price === (row.kind === 'photo' ? row.minPrice : null);
      return <li key={item.id}>
        <div><strong>{store}</strong>
          <span>{lowest && <small>最安 </small>}{item.current_price == null ? '価格未取得' : formatYen(item.current_price)}</span></div>
        {severalShops && (item.name !== product.name || fetched) && <p className="review-offer-note">
          {item.name !== product.name && <span>{item.name}</span>}{fetched && <span>{fetched}</span>}</p>}
        <div>{url && <a href={url} target="_blank" rel="noopener noreferrer">販売ページ <ArrowUpRight size={13} /></a>}
          {item.is_purchased ? <small>購入済み</small> : row.kind === 'photo' && !hasPurchasedOffer && (
            <button type="button" aria-pressed={included} disabled={busy}
              aria-label={store+'を予算に使う'} onClick={() => void countOffer(item.id)}>
              {included && <Check size={13} aria-hidden />}{included ? '予算に計上中' : 'この店を選ぶ'}
            </button>
          )}
        </div>
        {severalShops && <div className="review-offer-actions">
          {!item.is_purchased && <button type="button" disabled={busy} aria-label={store+'で購入済みにする'}
            onClick={() => void purchase(item.id)}>購入済みにする</button>}
          <button type="button" disabled={busy} aria-label={store+'の候補を削除'}
            onClick={() => void remove(photoShopDeleteIds(memberIds, item.id))}>削除</button>
        </div>}
      </li>;
    })}</ul>
    {row.kind === 'photo' && group?.budget_item_id != null && !hasPurchasedOffer && <Button type="button" variant="ghost"
      label="自動（最安）に戻す" className="review-text-action" isDisabled={busy} onClick={() => void countOffer(null)} />}
    {error && <p role="alert">{error}</p>}
    <div className="review-item-actions" inert={busy}>
      {row.kind === 'photo'
        ? <ItemCard embedded item={face} categories={categories} comparisonGroups={groups} onUpdate={onReload}
            onDelete={id => void remove(photoGroupDeleteIds(memberIds, id))} groupMemberIds={memberIds}
            offerPriceRefresh={offersPriceRefresh(shops.length)} shopCount={shops.length} />
        : <ItemCard embedded item={face} categories={categories} comparisonGroups={groups} onUpdate={onReload} onDelete={onDelete} />}
    </div>
  </div>;
}
