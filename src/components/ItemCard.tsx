'use client';

import { apiFetch } from '@/lib/api-fetch';
import { photoGroupSaveWrites } from '@/lib/capture/photo-group-actions';
import { sourceBadgeClass } from '@/lib/capture/photo-card-view';
import { displayableItemImageUrl, safeImgSrc } from '@/lib/capture/image-hosts';
import { linkableHttpUrl } from '@/lib/http-url';
import { tsukumoCatalogImage } from '@/lib/tsukumo-catalog';

import { useId, useState, useRef, type ReactNode } from 'react';
import { Item, Category, ComparisonGroup } from '@/types';
import { RAKUTEN_CREDIT } from '@/lib/capture/rakuten';
import { rakutenPriceCaption } from '@/lib/capture/rakuten-price-note';
import { Trash2, RefreshCw, ExternalLink, TrendingDown, TrendingUp, Calendar, Flag, Upload, ImageIcon, Clock, AlertTriangle } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { ja } from 'date-fns/locale';
import { scrapeFailureCaption } from '@/lib/scrape-failure-caption';
import { useAuth } from './AuthProvider';
import PriceChart from './PriceChart';

// SQLite の datetime('now') 形式（UTC、'YYYY-MM-DD HH:MM:SS'）を UTC として Date にパースする。
// タイムゾーン指定なしのまま new Date() に渡すとローカル時刻と解釈され経過時間がずれるため、
// オフセットが無い場合は末尾に 'Z' を付与して UTC として扱う。
function parseUtcDateTime(value: string): Date | null {
  const normalized = value.includes('T') ? value : value.replace(' ', 'T');
  const withZone = /Z$|[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : `${normalized}Z`;
  const date = new Date(withZone);
  return isNaN(date.getTime()) ? null : date;
}

interface ItemCardProps {
  item: Item;
  onUpdate: () => void;
  onDelete: (id: number) => void;
  categories?: Category[];
  comparisonGroups?: ComparisonGroup[];
  isLowestPrice?: boolean;
  heading?: string;
  extra?: ReactNode;
  info?: ReactNode;
  displayImageUrl?: string | null;
  groupMemberIds?: readonly number[];
  offerPriceRefresh?: boolean;
  shopCount?: number;
  shopTags?: readonly { label: string; source: string }[];
  // 新UIの商品詳細に埋め込むとき。画像・商品名・店・優先度・価格・メモ・購入時期は詳細側が一度だけ出す。
  embedded?: boolean;
}

const SEVERAL_SHOPS_PURCHASE = 'ショップが複数あります。ショップ一覧から購入したショップを選んで購入済みにしてください';

// アクションバー（light: gray-50 / dark: slate-700）の上で、通常・hover・focus が 4.5:1 を超える一色ずつ。
const auxiliaryActionClass = 'text-gray-600 hover:text-blue-700 focus:text-blue-700 dark:text-gray-300 dark:hover:text-blue-300 dark:focus:text-blue-300';

export default function ItemCard({ item, onUpdate, onDelete, categories = [], comparisonGroups = [], isLowestPrice = false, heading, extra, info, displayImageUrl, groupMemberIds, offerPriceRefresh = true, shopCount, shopTags, embedded = false }: ItemCardProps) {
  const { isGuest } = useAuth();
  const [unavailableCatalogImage, setUnavailableCatalogImage] = useState<string | null>(null);
  const [showChart, setShowChart] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState(false);
  const initialEditData = () => ({
    name: item.name || '',
    url: item.url || '',
    priority: item.priority,
    planned_purchase_date: item.planned_purchase_date || '',
    notes: item.notes || '',
    target_price: item.target_price || '',
    target_currency: item.target_currency || 'JPY',
    category_id: item.category_id || '',
    comparison_group_id: item.comparison_group_id || '',
    quantity: item.quantity || 1,
    image_url: item.image_url || '',
    current_price: item.current_price || '',
  });
  const [editData, setEditData] = useState(initialEditData);
  const [refreshMessage, setRefreshMessage] = useState('');
  const [refreshingUrl, setRefreshingUrl] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [showImageEdit, setShowImageEdit] = useState(false);
  const [uploading, setUploading] = useState(false);
  // 編集プレビューはアップロード API の戻りだけ（入力欄の文字列は img に載せない）。
  const [uploadPreviewSrc, setUploadPreviewSrc] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const purchaseLocked = shopCount != null && shopCount >= 2;
  const purchaseHintId = useId();
  const [purchaseHint, setPurchaseHint] = useState(false);

  const handleRefresh = async () => {
    setRefreshing(true);
    setRefreshMessage('');
    try {
      const response = await apiFetch(`/api/items/${item.id}/refresh`, { method: 'POST' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '商品情報を取得できませんでした');
      setRefreshMessage(data.note || '商品情報を更新しました');
      setEditing(false);
      onUpdate();
    } catch (error) {
      setRefreshMessage(error instanceof Error ? error.message : '商品情報を取得できませんでした');
    } finally {
      setRefreshing(false);
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);

      const res = await apiFetch('/api/upload', {
        method: 'POST',
        body: formData,
      });

      if (res.ok) {
        const { url } = await res.json();
        setEditData({ ...editData, image_url: url });
        setUploadPreviewSrc(safeImgSrc(typeof url === 'string' ? url : null));
      }
    } finally {
      setUploading(false);
    }
  };

  const handleSave = async () => {
    // 多重送信ガード: disabled 属性だけに依存せず、保存中は早期 return する
    if (saving) return;
    setSaving(true);
    setSaveError('');
    try {
      const nextUrl = editData.url || item.url;
      const payload = {
        name: editData.name || item.name,
        // 未変更の URL は送らない（サーバ側でも無視するが、誤整形を避ける）
        ...(nextUrl !== item.url ? { url: nextUrl } : {}),
        priority: editData.priority,
        planned_purchase_date: editData.planned_purchase_date || null,
        notes: editData.notes || null,
        target_price: editData.target_price ? Number(editData.target_price) : null,
        target_currency: editData.target_currency,
        category_id: editData.category_id ? Number(editData.category_id) : null,
        comparison_group_id: editData.comparison_group_id ? Number(editData.comparison_group_id) : null,
        quantity: Number(editData.quantity) || 1,
        ...(!isGuest ? { image_url: editData.image_url || null } : {}),
        current_price: editData.current_price ? Number(editData.current_price) : null,
      };
      const writes = groupMemberIds && groupMemberIds.length >= 2
        ? photoGroupSaveWrites(groupMemberIds, item.id, payload)
        : [{ id: item.id, body: payload }];
      const faceFirst = [
        ...writes.filter((write) => write.id === item.id),
        ...writes.filter((write) => write.id !== item.id),
      ];
      for (const write of faceFirst) {
        const res = await apiFetch(`/api/items/${write.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(write.body),
        });
        if (!res.ok) {
          // 失敗時はフォームを閉じず、APIのエラーメッセージがあればそれを優先表示する
          const data = await res.json().catch(() => null);
          setSaveError(data?.error || '保存に失敗しました。もう一度お試しください');
          return;
        }
      }
      // 成功時のみフォームを閉じる
      setEditing(false);
      setShowImageEdit(false);
      onUpdate();
    } catch {
      // ネットワーク例外時もフォームを開いたまま入力値を保持する
      setSaveError('保存に失敗しました。もう一度お試しください');
    } finally {
      setSaving(false);
    }
  };

  // URLを変更して再取得
  const handleRefreshWithNewUrl = async () => {
    if (!editData.url || editData.url === item.url) return;
    
    setRefreshingUrl(true);
    try {
      // まずURLを更新
      await apiFetch(`/api/items/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: editData.url }),
      });
      // その後再取得
      await apiFetch(`/api/items/${item.id}/refresh`, { method: 'POST' });
      onUpdate();
      setEditing(false);
    } finally {
      setRefreshingUrl(false);
    }
  };

  const handlePurchased = async () => {
    await apiFetch(`/api/items/${item.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_purchased: true }),
    });
    onUpdate();
  };

  // 前回価格との差分（previous_priceがあればそれを使用、なければoriginal_price）
  const previousPrice = item.previous_price ?? item.original_price;
  const priceChange = previousPrice && item.current_price
    ? item.current_price - previousPrice
    : 0;

  // 価格更新ステータス（last_scraped_at が無い手動アイテム等は表示しない）
  const lastScrapedDate = item.last_scraped_at ? parseUtcDateTime(item.last_scraped_at) : null;
  const rakutenPrice = rakutenPriceCaption(item);
  const scrapeFailed = item.scrape_status === 'failed';
  // 埋め込み時は、詳細側に無い情報があるときだけ情報欄を出す（優先度バッジだけの空段を作らない）。
  const hasFacts = Boolean(item.is_demo_sample) || item.added_by_agent_token_id != null || !!rakutenPrice || !!item.totalLabel
    || (item.quantity || 1) > 1 || priceChange !== 0 || !!lastScrapedDate || scrapeFailed || !!item.target_price;

  const sourceColors: Record<string, string> = {
    amazon: 'bg-orange-100 text-orange-800 dark:bg-orange-900/50 dark:text-orange-200',
    rakuten: 'bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-200',
    yahoo: 'bg-purple-100 text-purple-800 dark:bg-purple-900/50 dark:text-purple-200',
    other: 'bg-gray-100 text-gray-800 dark:bg-slate-600 dark:text-gray-100',
  };

  const sourceNames: Record<string, string> = {
    amazon: 'Amazon',
    rakuten: '楽天',
    yahoo: 'Yahoo!ショッピング',
    other: 'その他',
  };
  const productUrl = linkableHttpUrl(item.url);
  const storeLabel = item.source_name || sourceNames[item.source] || 'その他';
  const openStoreLabel =
    !productUrl
      ? null
      : item.source === 'other' && !item.source_name
        ? '商品ページを開く'
        : `${storeLabel}で開く`;
  const productTitle = heading || item.name;
  const storedImage = displayableItemImageUrl(
    displayImageUrl !== undefined ? displayImageUrl : item.image_url,
  );
  const catalog = displayImageUrl === undefined && !storedImage ? tsukumoCatalogImage(item.url) : null;
  // 保存URLは転送元かもしれない。保存名でも同じ商品番号を確認できたときだけ写真を補う。
  const catalogImage = catalog && item.name === `ツクモの商品（${catalog.productNumber}）` ? catalog.imageUrl : null;
  const shownImage = storedImage || (catalogImage !== unavailableCatalogImage ? catalogImage : null);
  const imageBody = shownImage ? (
    <img
      src={shownImage}
      onError={catalogImage ? () => setUnavailableCatalogImage(catalogImage) : undefined}
      alt={productTitle}
      loading="lazy"
      decoding="async"
      className="w-full h-full object-contain"
    />
  ) : (
    <div className="w-full h-full flex items-center justify-center text-gray-400 dark:text-gray-500">
      No Image
    </div>
  );

  return (
    <div className={embedded ? 'agenda-item agenda-item-embedded' : 'agenda-item bg-white dark:bg-slate-800 rounded-lg shadow-md overflow-hidden hover:shadow-lg transition-shadow'}>
      <div className={embedded ? 'flex' : 'agenda-item-body flex'}>
        {/* 画像（商品URLがあるときだけリンク。ドラッグハンドル・操作バーとは別領域） */}
        {embedded ? null : productUrl ? (
          <a
            href={productUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={openStoreLabel || `${productTitle}を開く`}
            className="w-32 h-32 flex-shrink-0 bg-gray-100 dark:bg-slate-700 block focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-inset"
          >
            {imageBody}
          </a>
        ) : (
          <div className="w-32 h-32 flex-shrink-0 bg-gray-100 dark:bg-slate-700">
            {imageBody}
          </div>
        )}

        {/* 情報 */}
        {(!embedded || hasFacts) && <div className="agenda-item-copy flex-1 p-4 min-w-0">
          {!embedded && <div className="flex items-center gap-2 mb-1 flex-wrap">
            {shopTags && shopTags.length > 0 ? shopTags.map((tag) => (
              <span key={tag.label} className={`text-xs px-2 py-0.5 rounded ${sourceBadgeClass(tag.source)}`}>
                {tag.label}
              </span>
            )) : (
              <span className={`text-xs px-2 py-0.5 rounded ${sourceColors[item.source] || sourceColors.other}`}>
                {storeLabel}
              </span>
            )}
            {item.category_name && item.category_color && (
              <span
                className="text-xs px-2 py-0.5 rounded"
                style={{
                  backgroundColor: `${item.category_color}20`,
                  color: item.category_color,
                }}
              >
                {item.category_name}
              </span>
            )}
            <div 
              className={`flex items-center gap-1 text-xs px-2 py-0.5 rounded ${
                item.priority <= 2 
                  ? 'bg-red-100 text-red-700' 
                  : item.priority === 3 
                    ? 'bg-yellow-100 text-yellow-700' 
                    : 'bg-gray-100 dark:bg-slate-700 text-gray-600 dark:text-gray-300'
              }`}
              title="優先度"
            >
              <Flag size={12} />
              {['', '最高', '高', '普通', '低', '最低'][item.priority]}
            </div>
          </div>}
          {Boolean(item.is_demo_sample) && <span className="text-xs text-amber-700 dark:text-amber-300">デモ商品・参考価格</span>}
          {item.added_by_agent_token_id != null && (
            <span className="text-xs text-sky-700 dark:text-sky-300">エージェントが追加</span>
          )}
          {!embedded && <h3 className="font-semibold text-gray-900 dark:text-gray-100 line-clamp-2">
            {productUrl ? (
              <a
                href={productUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:underline focus:underline focus:outline-none"
              >
                {productTitle}
              </a>
            ) : (
              productTitle
            )}
          </h3>}
          {!embedded && openStoreLabel && productUrl && (
            <a
              href={productUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-flex items-center gap-1.5 min-h-[44px] px-3 text-sm text-gray-600 dark:text-gray-300 border border-gray-300 dark:border-slate-500 rounded hover:bg-gray-100 dark:hover:bg-slate-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <ExternalLink size={16} aria-hidden="true" />
              {openStoreLabel}
            </a>
          )}

          <div className="mt-2 flex items-baseline gap-2 flex-wrap">
            {!embedded && <span className={`text-xl font-bold ${isLowestPrice ? 'text-green-600' : 'text-gray-900 dark:text-gray-100'}`}>
              ¥{item.current_price?.toLocaleString() || '---'}
            </span>}
            {rakutenPrice && (
              <span className="basis-full text-xs text-gray-400 dark:text-gray-500">
                更新 {rakutenPrice.fetchedAt}。{rakutenPrice.note}{' '}
                <a href={RAKUTEN_CREDIT.url} target="_blank" rel="noopener noreferrer" className="underline">
                  {RAKUTEN_CREDIT.label}
                </a>
              </span>
            )}
            {item.totalLabel && (
              <span className="text-xs px-2 py-0.5 bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300 rounded-full">
                {item.totalLabel}
              </span>
            )}
            {!embedded && isLowestPrice && (
              <span className="text-xs px-2 py-0.5 bg-green-100 text-green-700 rounded-full font-medium">
                🏷️ 最安
              </span>
            )}
            {(item.quantity || 1) > 1 && (
              <span className="text-sm text-gray-600 dark:text-gray-300">
                {embedded ? <>単価 ¥{item.current_price?.toLocaleString() || '---'} × {item.quantity}</> : <>
                × {item.quantity} = ¥{((item.current_price || 0) * (item.quantity || 1)).toLocaleString()}
                </>}
              </span>
            )}
            {priceChange !== 0 && (
              <span className={`text-sm flex items-center ${priceChange < 0 ? 'text-green-600' : 'text-red-600'}`}>
                {priceChange < 0 ? <TrendingDown size={14} /> : <TrendingUp size={14} />}
                ¥{Math.abs(priceChange).toLocaleString()}
              </span>
            )}
          </div>

          {/* 価格更新ステータス（経過時間・失敗警告） */}
          {(lastScrapedDate || scrapeFailed) && (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-400 dark:text-gray-500">
              {lastScrapedDate && (
                <span className="flex items-center gap-1" title={lastScrapedDate.toLocaleString('ja-JP')}>
                  <Clock size={12} />
                  価格更新: {formatDistanceToNow(lastScrapedDate, { addSuffix: true, locale: ja })}
                </span>
              )}
              {scrapeFailed && (
                <span
                  className="flex items-center gap-1 text-amber-600 dark:text-amber-400"
                  title={item.scrape_error || '価格の取得に失敗しました'}
                >
                  <AlertTriangle size={12} />
                  {scrapeFailureCaption(item.scrape_error, item.source, { forGuest: isGuest })}
                </span>
              )}
            </div>
          )}

          <div className="mt-1 flex flex-wrap gap-3 text-sm text-gray-600 dark:text-gray-300">
            {!embedded && item.planned_purchase_date && (
              <span className="flex items-center gap-1">
                <Calendar size={14} />
                購入予定: {item.planned_purchase_date}
              </span>
            )}
            {item.target_price && (
              <span className="flex items-center gap-1 text-orange-600">
                🎯 目標: {item.target_currency === 'USD' ? '$' : '¥'}{item.target_price.toLocaleString()}
              </span>
            )}
          </div>

          {!embedded && item.notes && (
            // 1行に切ると保存済みのメモがカードで読めない。幅で折り返して全文を出す。
            <p className="mt-1 max-w-full text-sm text-gray-600 dark:text-gray-300 whitespace-pre-wrap break-words">{item.notes}</p>
          )}
          {info}
        </div>}
      </div>

      {/* アクション */}
      <div className="agenda-item-actions px-4 py-2 bg-gray-50 dark:bg-slate-700 flex items-center justify-between border-t">
        <div className="flex gap-2">
          {offerPriceRefresh && (
            <button
              onClick={handleRefresh}
              disabled={refreshing || !productUrl}
              aria-label="価格を更新"
              title={productUrl ? "商品名・価格・画像をURLから更新" : "商品URLを登録すると更新できます"}
              className={`${auxiliaryActionClass} disabled:opacity-50`}
            >
              <RefreshCw size={18} className={refreshing ? 'animate-spin' : ''} />
            </button>
          )}
          <button
            onClick={() => setShowChart(!showChart)}
            className={`text-sm ${auxiliaryActionClass}`}
          >
            価格推移
          </button>
          <button
            onClick={() => {
              setSaveError('');
              if (!editing) {
                setEditData(initialEditData());
                // 編集開始時は保存済み画像だけをプレビュー（入力欄の文字列は img に載せない）
                setUploadPreviewSrc(safeImgSrc(item.image_url));
              } else {
                setUploadPreviewSrc(null);
              }
              setEditing(!editing);
            }}
            className={`text-sm ${auxiliaryActionClass}`}
          >
            編集
          </button>
        </div>
        <div className="flex gap-2">
          {purchaseLocked ? embedded ? null : (
            <span className="relative group">
              <button
                type="button"
                aria-disabled="true"
                aria-describedby={purchaseHintId}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setPurchaseHint((current) => !current);
                }}
                className="cursor-not-allowed rounded bg-gray-200 px-3 py-1 text-sm text-gray-500"
              >
                購入済みにする
              </button>
              <span
                id={purchaseHintId}
                role="tooltip"
                className={`${purchaseHint ? 'block' : 'hidden'} group-hover:block group-focus-within:block pointer-events-none absolute bottom-full right-0 z-20 mb-2 w-64 rounded-md bg-gray-900 px-2 py-1 text-left text-xs font-normal leading-snug text-white shadow-lg`}
              >
                {SEVERAL_SHOPS_PURCHASE}
              </span>
            </span>
          ) : (
            <button
              onClick={handlePurchased}
              className="text-sm px-3 py-1 bg-green-100 text-green-700 rounded hover:bg-green-200"
            >
              購入済みにする
            </button>
          )}
          <button
            onClick={() => onDelete(item.id)}
            aria-label="削除"
            className="text-red-400 hover:text-red-600"
          >
            <Trash2 size={18} />
          </button>
        </div>
      </div>

      {/* 価格チャート */}
      {showChart && (
        <div className="p-4 border-t">
          <PriceChart
            itemId={item.id}
            url={item.url}
            source={item.source}
            targetPrice={item.target_price}
            targetCurrency={item.target_currency}
          />
        </div>
      )}

      {refreshMessage && <p role="status" className="px-4 py-2 text-sm text-gray-600 dark:text-gray-300">{refreshMessage}</p>}

      {/* 編集フォーム */}
      {editing && (
        <div className="p-4 border-t bg-gradient-to-b from-gray-50/50 to-white dark:from-slate-700/30 dark:to-slate-800">
          <div className="space-y-4">
            {/* 基本情報 */}
            <div className="border-l-2 border-orange-500 pl-3">
              <div className="flex items-center gap-1.5 mb-2">
                <svg className="w-3.5 h-3.5 text-orange-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4"/></svg>
                <span className="text-xs font-semibold text-orange-600 dark:text-orange-400">基本情報</span>
              </div>
              <div className="space-y-2">
                <div className="grid grid-cols-12 gap-2">
                  <div className="col-span-8">
                    <input
                      type="text"
                      value={editData.name}
                      onChange={(e) => setEditData({ ...editData, name: e.target.value })}
                      placeholder="商品名"
                      className="w-full px-2.5 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/20"
                    />
                  </div>
                  <div className="col-span-4">
                    <select
                      value={editData.priority}
                      onChange={(e) => setEditData({ ...editData, priority: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:outline-none focus:border-orange-500"
                    >
                      {[1, 2, 3, 4, 5].map((n) => (
                        <option key={n} value={n}>{n}-{['', '最高', '高', '普通', '低', '最低'][n]}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-12 gap-2">
                  <div className="col-span-8">
                    <input
                      type="text"
                      value={editData.url}
                      onChange={(e) => setEditData({ ...editData, url: e.target.value })}
                      placeholder="商品URL"
                      className="w-full px-2.5 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-500 dark:text-gray-400 focus:outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/20"
                    />
                  </div>
                  <div className="col-span-4">
                    <div className="flex gap-1">
                      <span className="flex items-center px-2 text-sm text-gray-400 dark:text-gray-500">¥</span>
                      <input
                        type="number"
                        value={editData.current_price}
                        onChange={(e) => setEditData({ ...editData, current_price: e.target.value })}
                        placeholder="価格"
                        className="w-full px-2.5 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/20"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* 購入計画 */}
            <div className="border-l-2 border-orange-500 pl-3">
              <div className="flex items-center gap-1.5 mb-2">
                <svg className="w-3.5 h-3.5 text-orange-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
                <span className="text-xs font-semibold text-orange-600 dark:text-orange-400">購入計画</span>
              </div>
              <div className="grid grid-cols-12 gap-2">
                <div className="col-span-4">
                  <input
                    type="date"
                    value={editData.planned_purchase_date}
                    onChange={(e) => setEditData({ ...editData, planned_purchase_date: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:outline-none focus:border-orange-500"
                  />
                </div>
                <div className="col-span-2">
                  <input
                    type="number"
                    min="1"
                    value={editData.quantity}
                    onChange={(e) => setEditData({ ...editData, quantity: Math.max(1, Number(e.target.value) || 1) })}
                    placeholder="個数"
                    className="w-full px-2.5 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:outline-none focus:border-orange-500 text-center"
                  />
                </div>
                <div className="col-span-6">
                  <div className="flex">
                    <select
                      value={editData.target_currency}
                      onChange={(e) => setEditData({ ...editData, target_currency: e.target.value as 'JPY' | 'USD' })}
                      className="px-2 py-1.5 text-sm rounded-l-lg border border-r-0 border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-600 text-gray-900 dark:text-white focus:outline-none"
                    >
                      <option value="JPY">¥</option>
                      <option value="USD">$</option>
                    </select>
                    <input
                      type="number"
                      value={editData.target_price}
                      onChange={(e) => setEditData({ ...editData, target_price: e.target.value ? Number(e.target.value) : '' })}
                      placeholder="目標価格"
                      className="flex-1 px-2.5 py-1.5 text-sm rounded-r-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:outline-none focus:border-orange-500"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* 分類 */}
            <div className="border-l-2 border-orange-500 pl-3">
              <div className="flex items-center gap-1.5 mb-2">
                <svg className="w-3.5 h-3.5 text-orange-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z"/></svg>
                <span className="text-xs font-semibold text-orange-600 dark:text-orange-400">分類</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={editData.category_id}
                  onChange={(e) => setEditData({ ...editData, category_id: e.target.value })}
                  className="w-full px-2.5 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:outline-none focus:border-orange-500"
                >
                  <option value="">カテゴリなし</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                <select
                  value={editData.comparison_group_id}
                  onChange={(e) => setEditData({ ...editData, comparison_group_id: e.target.value })}
                  className="w-full px-2.5 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:outline-none focus:border-orange-500"
                >
                  <option value="">比較Gなし</option>
                  {comparisonGroups.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
              </div>
            </div>

            {/* メモ・画像（折りたたみ） */}
            <details className="border-l-2 border-orange-500 pl-3 group">
              <summary className="flex items-center gap-1.5 cursor-pointer text-xs font-semibold text-orange-600 dark:text-orange-400 hover:text-orange-700 dark:hover:text-orange-300">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>
                {isGuest ? 'メモ（画像追加はログイン後）' : 'メモ・画像'}
              </summary>
              <div className="mt-2 space-y-2">
                <textarea
                  value={editData.notes}
                  onChange={(e) => setEditData({ ...editData, notes: e.target.value })}
                  placeholder="メモを入力..."
                  rows={2}
                  className="w-full px-2.5 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:outline-none focus:border-orange-500 resize-none"
                />
                <div className="flex gap-2">
                  <input
                    type="text"
                    disabled={isGuest}
                    value={editData.image_url}
                    onChange={(e) => {
                      setEditData({ ...editData, image_url: e.target.value });
                      setUploadPreviewSrc(null);
                    }}
                    placeholder="画像URL"
                    className="flex-1 px-2.5 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:outline-none focus:border-orange-500"
                  />
                  <input
                    type="file"
                    disabled={isGuest}
                    ref={fileInputRef}
                    onChange={handleImageUpload}
                    accept="image/*"
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploading || isGuest}
                    className="px-2 py-1.5 border border-gray-200 dark:border-slate-600 rounded-lg hover:bg-gray-50 dark:hover:bg-slate-600 disabled:opacity-50"
                    title="画像アップロード"
                  >
                    <Upload size={16} className="text-gray-400" />
                  </button>
                </div>
                {uploadPreviewSrc && (
                  <img src={uploadPreviewSrc} alt="プレビュー" className="h-12 w-12 object-cover rounded" />
                )}
              </div>
            </details>

            {/* 保存エラー */}
            {saveError && (
              <div role="alert" className="text-red-500 text-sm">{saveError}</div>
            )}

            {/* ボタン */}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                onClick={() => { setSaveError(''); setUploadPreviewSrc(null); setEditing(false); }}
                className="px-3 py-1.5 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
              >
                キャンセル
              </button>
              <button
                onClick={handleSave}
                disabled={saving}
                className="px-4 py-1.5 text-sm bg-gradient-to-r from-orange-500 to-orange-600 text-white rounded-lg hover:from-orange-600 hover:to-orange-700 font-medium shadow-sm disabled:opacity-50"
              >
                {saving ? '保存中...' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}
      {extra}
    </div>
  );
}
