#!/bin/sh
# ติดตั้ง hook ของ git ในเครื่องนี้ (git ไม่ซิงก์ .git/hooks ให้เอง)
#   bash tools/hooks/install.sh
set -e
root=$(git rev-parse --show-toplevel)
dir=$(git rev-parse --git-path hooks)
for h in pre-push; do
  cp "$root/tools/hooks/$h" "$dir/$h"
  chmod +x "$dir/$h"
  echo "ติดตั้งแล้ว: $dir/$h"
done
