import logoSrc from '../assets/logo.webp'

// Logo thương hiệu dùng chung: giữ nguyên ảnh/tỉ lệ gốc, phủ vệt sáng
// alpha-mask + sao nhỏ như logo menu goldenfarm.com.vn. Lớp sáng chỉ
// nằm trên nét logo (mask bằng chính file logo), không tràn ra ngoài.
export default function BrandLogo({ alt = 'Golden Farm', imgClassName = '' }) {
  return (
    <span
      className="gf-brand-logo"
      style={{ '--gf-brand-logo-mask': `url("${logoSrc}")` }}
    >
      <img
        src={logoSrc}
        alt={alt}
        className={imgClassName}
        width={640}
        height={346}
        style={{ height: 'var(--gf-logo-h, 36px)', width: 'auto', aspectRatio: '640 / 346', display: 'block', objectFit: 'contain' }}
      />
      <span className="gf-brand-logo-shine" aria-hidden="true" />
      <span className="gf-brand-logo-stars" aria-hidden="true">
        <i /><i /><i /><i />
      </span>
    </span>
  )
}
