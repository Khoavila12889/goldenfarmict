#!/usr/bin/env bash
# GoldenFarm ICT — Full Server Backup Script (Host/Cron)
# Sao lưu:
#   1. PostgreSQL dump định dạng custom (-Fc, nén sẵn, hỗ trợ pg_restore song song)
#   2. File nghiệp vụ trong backend/uploads và backend/storage (loại trừ cache & thư mục backup)
#   3. Cấu hình hạ tầng (.env, .env.wa, .env.zalo, docker-compose.yml) — tùy chọn INCLUDE_ENV=1
#
# Cách dùng thủ công:
#   ./tools/server-backup.sh
#   INCLUDE_ENV=1 RETENTION_DAYS=14 ./tools/server-backup.sh
#
# Ví dụ crontab (chạy 02:30 mỗi ngày):
#   30 2 * * * /home/goldenfarmict/tools/server-backup.sh >> /home/goldenfarmict/backups/server-backup.log 2>&1

set -euo pipefail

PROJECT_DIR="${PROJECT_DIR:-/home/goldenfarmict}"
BACKUP_ROOT="${BACKUP_ROOT:-${PROJECT_DIR}/backups/server-auto}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
INCLUDE_ENV="${INCLUDE_ENV:-0}"
PG_CONTAINER="${PG_CONTAINER:-goldenfarm-postgres}"

STAMP="$(date +%Y%m%d_%H%M%S)"
WORK_DIR="${BACKUP_ROOT}/${STAMP}"
ARCHIVE_PATH="${BACKUP_ROOT}/goldenfarm_server_${STAMP}.tar.gz"

mkdir -p "${WORK_DIR}"
trap 'rm -rf "${WORK_DIR}"' EXIT

echo "[$(date '+%F %T')] Bắt đầu server backup -> ${ARCHIVE_PATH}"

# 1. Dump PostgreSQL từ container
docker exec "${PG_CONTAINER}" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "${WORK_DIR}/postgres.dump"
echo "  ✓ PostgreSQL dump: $(du -h "${WORK_DIR}/postgres.dump" | cut -f1)"

# 2. Đóng gói uploads/ và storage/ (loại trừ cache và thư mục backup)
tar -czf "${WORK_DIR}/app_files.tar.gz" \
  -C "${PROJECT_DIR}/backend" \
  --exclude='uploads/documents/pages' \
  --exclude='uploads/forum/pages' \
  --exclude='storage/craft-cache' \
  --exclude='storage/thumb_cache' \
  --exclude='storage/crafttest' \
  --exclude='storage/chat-archives' \
  --exclude='storage/module-backups' \
  --exclude='storage/login-background/backups' \
  uploads storage
echo "  ✓ Business files: $(du -h "${WORK_DIR}/app_files.tar.gz" | cut -f1)"

# 3. Cấu hình hạ tầng (chỉ kèm khi INCLUDE_ENV=1 để bảo mật)
if [[ "${INCLUDE_ENV}" == "1" ]]; then
  mkdir -p "${WORK_DIR}/infra"
  for f in .env .env.wa .env.zalo docker-compose.yml; do
    if [[ -f "${PROJECT_DIR}/${f}" ]]; then
      cp -p "${PROJECT_DIR}/${f}" "${WORK_DIR}/infra/"
    fi
  done
  echo "  ✓ Infra configs copied (INCLUDE_ENV=1)"
fi

# 4. Ghi checksum & nén thành 1 gói duy nhất
(cd "${WORK_DIR}" && sha256sum * 2>/dev/null > SHA256SUMS || true)
tar -czf "${ARCHIVE_PATH}" -C "${BACKUP_ROOT}" "${STAMP}"
chmod 600 "${ARCHIVE_PATH}"
echo "  ✓ Hoàn tất gói backup: ${ARCHIVE_PATH} ($(du -h "${ARCHIVE_PATH}" | cut -f1))"

# 5. Dọn bản cũ hơn RETENTION_DAYS ngày
find "${BACKUP_ROOT}" -maxdepth 1 -name 'goldenfarm_server_*.tar.gz' -type f -mtime "+${RETENTION_DAYS}" -print -delete
echo "[$(date '+%F %T')] Xong."
