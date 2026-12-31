#!/usr/bin/env bash
# Delete Utterlog backup artifacts that fell out of the 14-day retention window.
# Install to /usr/local/bin/utterlog-backup-clean.sh (chmod 755); BACKUP_DIR can
# be overridden by the systemd unit (template placeholder __BACKUP_DIR__).
set -euo pipefail
BACKUP_DIR="${BACKUP_DIR:-/opt/utterlog-shared/backups}"
find "$BACKUP_DIR" -maxdepth 1 -type f \
  \( -name 'utterlog-backup-*' -o -name 'db-*' -o -name 'backup-*' \) \
  -mtime +14 -print -delete
