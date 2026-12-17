// Nút Back điện thoại trong Tài liệu: quay ra thư mục cha từng cấp một.
// breadcrumbs: [{ROOT}, {ổ đĩa}, {thư mục con}, ...]
// - [ROOT] (gốc Tài liệu): null -> Back về Dashboard (backButton.js xử lý).
// - [ROOT, GOOGLE DRIVE]: 0 -> về gốc Tài liệu.
// - [ROOT, GOOGLE DRIVE, SOFT]: 1 -> về GOOGLE DRIVE.
export function documentsBackIndex(breadcrumbs) {
  if (!Array.isArray(breadcrumbs) || breadcrumbs.length <= 1) return null
  return breadcrumbs.length - 2
}
