#!/bin/sh
# Внешняя копия базы ALPHA. Само приложение раз в сутки делает копию в /var/lib/alpha/data/backups и хранит 7 штук,
# но они лежат на том же диске. Этот скрипт кладёт копию ещё и в другое место (второй сервер или хранилище в Казахстане).
#
#   sh backup.sh            ежедневная копия (запускается по расписанию cron, см. DEPLOY.md)
#   sh backup.sh pre-update копия перед обновлением (update.sh сам делает для неё свежую копию и передаёт её через BACKUP_SRC)
#
# Куда отправлять, задаёт переменная BACKUP_TARGET в файле /opt/alpha/deploy/backup.env, например:
#   BACKUP_TARGET=backup@backup-server.kz:/srv/alpha-backups      (копирование по SSH)
#   BACKUP_TARGET=/mnt/backup-disk/alpha                          (смонтированный диск или сетевая папка)
# Если BACKUP_TARGET не задан, копия остаётся только на этом сервере в /var/lib/alpha/backups-local (хуже, но лучше, чем ничего).
set -e
umask 077   # в копиях телефоны и имена гостей: файлы читает только владелец
DATA=/var/lib/alpha/data
LOCAL=/var/lib/alpha/backups-local
KEEP_DAYS=30
TAG="${1:-daily}"
[ -f "$(dirname "$0")/backup.env" ] && . "$(dirname "$0")/backup.env"

mkdir -p "$LOCAL" && chmod 700 "$LOCAL"
# берём самую свежую встроенную копию (приложение делает их через VACUUM INTO: она целостная, даже если база в работе)
SRC="${BACKUP_SRC:-$(ls -1 "$DATA"/backups/alpha-*.db 2>/dev/null | sort | tail -1)}"
if [ -z "$SRC" ]; then echo "Встроенных копий ещё нет: приложение создаёт первую в течение 6 часов после запуска."; exit 1; fi

STAMP=$(date +%Y-%m-%d_%H%M)
OUT="$LOCAL/alpha-$TAG-$STAMP.db.gz"
gzip -c "$SRC" > "$OUT" && chmod 600 "$OUT"
echo "Копия: $OUT ($(du -h "$OUT" | cut -f1)), источник $(basename "$SRC")"

if [ -n "$BACKUP_TARGET" ]; then
  case "$BACKUP_TARGET" in
    *:*) scp -q -o BatchMode=yes "$OUT" "$BACKUP_TARGET/" ;;
    *)   mkdir -p "$BACKUP_TARGET" && cp "$OUT" "$BACKUP_TARGET/" ;;
  esac
  echo "Отправлено в $BACKUP_TARGET"
else
  echo "BACKUP_TARGET не задан: копия лежит только на этом сервере."
fi

# старые копии на этом сервере удаляем (на внешнем месте чистите по своему правилу)
find "$LOCAL" -name 'alpha-*.db.gz' -mtime +$KEEP_DAYS -delete
