#!/bin/sh
# Обновление ALPHA на сервере: забирает новую версию из GitHub, пересобирает и перезапускает приложение.
# Запускать на сервере:  sh /opt/alpha/deploy/update.sh
# Данные (база) лежат в /var/lib/alpha/data и при обновлении не трогаются.
set -e
umask 077   # снимок базы содержит данные гостей: только для владельца
cd "$(dirname "$0")/.."

echo "Было:  $(git log --oneline -1)"
# перед обновлением делаем свежую целостную копию базы (VACUUM INTO работает при включённом сайте): если что-то пойдёт не так, можно вернуться
mkdir -p /var/lib/alpha/data/preupdate && chmod 700 /var/lib/alpha/data/preupdate
(cd deploy && docker compose exec -T app node -e "const {DatabaseSync}=require('node:sqlite');const f='/data/preupdate/alpha-pre-update.db';require('fs').rmSync(f,{force:true});new DatabaseSync('/data/alpha.db').exec(\"VACUUM INTO '\"+f+\"'\");console.log('свежая копия готова')") \
  && BACKUP_SRC=/var/lib/alpha/data/preupdate/alpha-pre-update.db sh deploy/backup.sh pre-update \
  || echo "ВНИМАНИЕ: копию перед обновлением сделать не удалось (при первом запуске это нормально)"
# промежуточный снимок больше не нужен: копия уже сделана в backups-local и отправлена во внешнее место
rm -f /var/lib/alpha/data/preupdate/alpha-pre-update.db

git fetch --quiet origin main
git merge --ff-only origin/main
echo "Стало: $(git log --oneline -1)"

# прошлую версию запоминаем под отдельным именем для отката
docker tag alpha-coffee:latest alpha-coffee:previous 2>/dev/null || true
cd deploy
docker compose build app
docker compose up -d

# ждём, пока сайт ответит
for i in $(seq 1 30); do
  if docker compose exec -T app wget -qO- http://127.0.0.1:3000/healthz >/dev/null 2>&1; then echo "Сайт отвечает: обновление прошло."; docker image prune -f >/dev/null; exit 0; fi
  sleep 2
done
echo "Сайт не ответил за минуту. Смотрите журнал:  docker compose logs --tail 80 app"
echo "Откат: см. раздел «Обновление и откат» в DEPLOY.md"
exit 1
