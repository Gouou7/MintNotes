import { formatHistoryBytes } from "../history";

interface StorageCategory {
  label: string;
  bytes: number;
  tone: "notes" | "attachments" | "history" | "avatar" | "trash";
}

/** Categories must be disjoint so every byte occupies exactly one segment. */
export function StorageBreakdown({ label, totalBytes, categories, quota }: {
  label: string;
  totalBytes: number;
  categories: readonly StorageCategory[];
  quota?: { bytes: number; label: string };
}) {
  const limit = quota ? Math.max(1, quota.bytes) : undefined;
  const chartBytes = Math.max(totalBytes, limit ?? 0);
  return <div className="storage-breakdown">
    <p className="storage-breakdown-label">{label}</p>
    <div className="storage-composition" role={quota ? "progressbar" : undefined} aria-hidden={quota ? undefined : true}
      aria-label={quota?.label} aria-valuemin={quota ? 0 : undefined} aria-valuemax={limit} aria-valuenow={limit === undefined ? undefined : Math.min(totalBytes, limit)}>
      {categories.filter(({ bytes }) => bytes > 0).map(({ label, tone, bytes }) => <span className={`storage-tone-${tone}`} key={label} style={{ width: `${chartBytes > 0 ? bytes / chartBytes * 100 : 0}%` }} />)}
    </div>
    <dl className="storage-categories">
      {categories.map(({ label, tone, bytes }) => <div className="storage-count-item" key={label}><dt><span className={`storage-dot storage-tone-${tone}`} aria-hidden="true" />{label}</dt><dd>{formatHistoryBytes(bytes)}</dd></div>)}
    </dl>
  </div>;
}
