/** The Paiton mark: an orange circuit trace on the navy of assets/paiton-banner.svg. */
export function BrandMark({ size = 34 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 34 34" fill="none" aria-hidden="true">
      <rect x="1" y="1" width="32" height="32" rx="8" fill="#111a24" />
      <rect x="1" y="1" width="32" height="32" rx="8" stroke="#263848" />
      {/* circuit traces */}
      <path d="M8 25V13a4 4 0 0 1 4-4h6" stroke="#f47c48" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M18 9v8m0 0a4 4 0 0 0 4 4h4" stroke="#f47c48" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="8" cy="25" r="2" fill="#f47c48" />
      <circle cx="26" cy="21" r="2" fill="#f47c48" />
      <circle cx="18" cy="17" r="1.6" fill="#ffd9c4" />
    </svg>
  );
}

export function BrandLockup() {
  return (
    <div className="brand">
      <BrandMark />
      <div>
        <div className="brand-name">Paiton</div>
        <div className="brand-sub">Dashboard</div>
      </div>
    </div>
  );
}