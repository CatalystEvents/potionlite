#!/bin/sh
set -eu
state=.wrangler/showcase
bun run styles
bunx wrangler d1 migrations apply DB --local --persist-to "$state"
bunx wrangler d1 execute DB --local --persist-to "$state" --file=test/showcase.sql
exec bunx wrangler dev --port 8787 --persist-to "$state" --var 'ORG_NAME:Lantern Lake Arts Collective' --var 'MAIL_FROM:hello@example.org'
