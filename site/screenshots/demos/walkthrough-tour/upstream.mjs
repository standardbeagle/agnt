// Upstream for the walkthrough-tour film: "Tin Gull Coffee", a small order page
// the coding assistant has just built. Two views on one document: the menu at
// / and checkout at /checkout (client-side routing with history.pushState, so
// a walkthrough step can wait for the URL to change). Adding a drink updates
// the cart count; the cart button opens checkout. Everything is invented and
// fixed, with no network calls past this server. Loopback only.
//
// The header and menu markup is also published as the static snapshot of a
// public walkthrough share (publish.Board: the share's page). A board share
// accepts only sanitized markup (internal/publish/board.go): no ids, no inline
// style, no svg paths, no data-* attributes, and text in Go's html.Render form.
// So the markup here keeps to that form (class selectors only, drawings as data:image backgrounds,
// no quotes or apostrophes in text), and one set of walkthrough steps targets
// both the live page and the snapshot.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8033;

export const CSS = `:root { --wall:#a5dbe6; --grout:#93cedb; --cobalt:#1b3a9c; --ink:#14235a; --coral:#c93a1b; --enamel:#fff; --rim:#d5e4ee; }
* { margin:0; box-sizing:border-box; }
body { min-height:100vh; font:500 17px/1.4 Mukta, "Segoe UI", Roboto, sans-serif; color:var(--ink); background:linear-gradient(var(--grout) 2px, transparent 2px) 0 0/64px 64px, linear-gradient(90deg, var(--grout) 2px, transparent 2px) 0 0/64px 64px var(--wall); }
.top { display:flex; align-items:center; justify-content:space-between; gap:24px; padding:11px 130px 11px 40px; background:var(--enamel); border-bottom:7px solid var(--cobalt); }
.logo, h1, .drink h2, .panel h2, .price { font-family:Sansita, "Segoe UI", Roboto, sans-serif; font-weight:800; color:var(--cobalt); }
.logo { display:flex; align-items:center; gap:12px; font-size:27px; line-height:1.2; white-space:nowrap; }
.mark { width:46px; height:46px; background:url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCI+PGNpcmNsZSBjeD0iMzIiIGN5PSIzMiIgcj0iMzEiIGZpbGw9IiMxYjNhOWMiLz48Y2lyY2xlIGN4PSIzMiIgY3k9IjMyIiByPSIyNSIgZmlsbD0iI2ZmZmZmZiIvPjxwYXRoIGZpbGw9IiMxYjNhOWMiIGQ9Ik0xMyA0MGMxMiAyIDE4LTEgMjItOCAyLTYgNi0xMSAxMi0xMCAzIDAgNSAzIDUgNWw2IDItNyAyYy0xIDktOSAxNi0yMCAxNi05IDAtMTQtMy0xOC03eiIvPjxwYXRoIGZpbGw9IiNmZmZmZmYiIGQ9Ik0yMCA0MGM4IDEgMTQtMSAxOC02LTEgOC05IDExLTE4IDZ6Ii8+PHBhdGggZmlsbD0iI2U4NTAyZiIgZD0iTTUyIDI2bDggMy05IDJ6Ii8+PGNpcmNsZSBjeD0iNDciIGN5PSIyNiIgcj0iMS44MDAiIGZpbGw9IiNmZmZmZmYiLz48cGF0aCBzdHJva2U9IiNlODUwMmYiIHN0cm9rZS13aWR0aD0iMi41MDAiIGQ9Ik0zMSA0N3Y3TTM3IDQ2djciLz48L3N2Zz4=") center/contain no-repeat; }
.nav { display:flex; gap:28px; font-weight:700; line-height:1.6; }
.cart { display:flex; align-items:center; gap:10px; height:44px; background:var(--cobalt); color:#fff; border:0; border-radius:8px; padding:0 14px 0 18px; font:inherit; font-weight:700; cursor:pointer; }
.cart-count { background:#fff; color:var(--cobalt); border-radius:50%; min-width:26px; height:26px; line-height:26px; text-align:center; }
button:focus-visible { outline:3px solid var(--coral); outline-offset:3px; }
.wrap { max-width:1200px; margin:0 auto; padding:14px 40px 24px; }
h1 { font-size:58px; line-height:1.2; letter-spacing:-.01em; }
.sub { font-size:19px; line-height:1.3; }
.menu { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); margin-top:12px; background:linear-gradient(transparent 172px, var(--cobalt) 172px, var(--cobalt) 184px, var(--enamel) 184px); }
.drink { display:flex; flex-direction:column; min-width:0; padding:0 22px 18px; }
.cup { height:174px; margin-bottom:22px; background:center bottom/auto 166px no-repeat; }
.c0 { background-image:url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyMjAgMTgwIj48cGF0aCBmaWxsPSJub25lIiBzdHJva2U9IiMxYjNhOWMiIHN0cm9rZS13aWR0aD0iMTYiIGQ9Ik0xNjAgODRjNTAtMTIgNTQgNTgtNiA1NiIvPjxwYXRoIGZpbGw9Im5vbmUiIHN0cm9rZT0iI2ZmZmZmZiIgc3Ryb2tlLXdpZHRoPSI5IiBkPSJNMTYwIDg0YzUwLTEyIDU0IDU4LTYgNTYiLz48cGF0aCBmaWxsPSIjZmZmZmZmIiBkPSJNMzYgNTZsOCAxMDhxMiAxNCAxNiAxNGg3NnExNCAwIDE2LTE0bDgtMTA4eiIvPjxwYXRoIGZpbGw9IiNkNWU0ZWUiIGQ9Ik0xMzIgNjBsLTYgMTE4aDEwcTE0IDAgMTYtMTRsOC0xMDh6Ii8+PGVsbGlwc2UgY3g9Ijk4IiBjeT0iNTQiIHJ4PSI2NiIgcnk9IjI1IiBmaWxsPSIjMWIzYTljIi8+PGVsbGlwc2UgY3g9Ijk4IiBjeT0iNTQiIHJ4PSI1NyIgcnk9IjE5IiBmaWxsPSIjOWI1YTJjIi8+PHBhdGggZmlsbD0iI2ZmZjNkZiIgZD0iTTk4IDY5Yy0zNC05LTM4LTI0LTIwLTI2IDExLTEgMTggMyAyMCA3IDItNCA5LTggMjAtNyAxOCAyIDE0IDE3LTIwIDI2eiIvPjxwYXRoIGZpbGw9IiMyMjI1MmUiIGQ9Ik01NCAxNTJsOS00IDUgNy03IDYtOC0yek00NiA5Nmw1LTIgMyA1LTYgM3oiLz48L3N2Zz4="); }
.c1 { background-image:url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyMjAgMTgwIj48cGF0aCBmaWxsPSIjZTg1MDJmIiBkPSJNMjAgODRjNCA1OCAzNCA4MiA1NCA4NnY4aDU0di04YzIwLTQgNTAtMjggNTQtODZ6Ii8+PHBhdGggZmlsbD0iI2M1M2ExYyIgZD0iTTE1MCA4NGMtNCA0NC0xNiA3NC0zNiA5NGgxNHYtOGMyMC00IDUwLTI4IDU0LTg2eiIvPjxlbGxpcHNlIGN4PSIxMDEiIGN5PSI4MiIgcng9IjgyIiByeT0iMjciIGZpbGw9IiNmZmZmZmYiLz48ZWxsaXBzZSBjeD0iMTAxIiBjeT0iODMiIHJ4PSI3MiIgcnk9IjIwIiBmaWxsPSIjN2ZhZTJmIi8+PHBhdGggZmlsbD0ibm9uZSIgc3Ryb2tlPSIjY2ZlMzhhIiBzdHJva2Utd2lkdGg9IjUiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgZD0iTTUyIDgycTE0LTEwIDQwLTlNNjAgOTBxMjAgNiA0NCA0Ii8+PHBhdGggZmlsbD0iI2U3YzA3YSIgZD0iTTEyNiA4OGwxMi00OCAyNiA3LTE0IDQ2cS0xNCA0LTI0LTV6Ii8+PHBhdGggc3Ryb2tlPSIjYTk3NzJmIiBzdHJva2Utd2lkdGg9IjIuNTAwIiBkPSJNMTMyIDg4bDEyLTQ1TTEzOSA5MWwxMi00Nk0xNDYgOTJsMTItNDUiLz48cGF0aCBmaWxsPSIjYzg5NjRhIiBkPSJNMTQyIDEybDI2IDctNiAyOC0yNi03eiIvPjxwYXRoIHN0cm9rZT0iIzFiM2E5YyIgc3Ryb2tlLXdpZHRoPSI0IiBkPSJNMTM3IDM4bDI3IDciLz48cGF0aCBmaWxsPSIjMjIyNTJlIiBkPSJNNTIgMTM4bDgtNSA2IDYtNiA3LTctMnoiLz48L3N2Zz4="); }
.c2 { background-image:url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyMjAgMTgwIj48cGF0aCBzdHJva2U9IiNlODUwMmYiIHN0cm9rZS13aWR0aD0iOSIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBkPSJNMTI4IDk4TDE1MiA2Ii8+PHBhdGggZmlsbD0iI2VhZjhmYiIgZD0iTTU2IDI2aDEwNGwtMTIgMTQ2cS0xIDYtOCA2SDc2cS03IDAtOC02eiIvPjxwYXRoIGZpbGw9IiM0YTFmMTIiIGQ9Ik01OSA1OGg5OGwtOSAxMTJxLTEgNC02IDRINzRxLTUgMC02LTR6Ii8+PHBhdGggZmlsbD0iIzZkMzQyMCIgZD0iTTU5IDU4aDk4bC0xIDEySDYweiIvPjxwYXRoIGZpbGw9IiNjZmVlZjUiIGZpbGwtb3BhY2l0eT0iLjkiIGQ9Ik03MCA0NmwzMC04IDggMzAtMzAgOHpNMTEyIDQ0bDI4IDYtNiAyOS0yOS02ek03NiA4OGwyOCA0LTQgMjgtMjgtNHpNMTEyIDkwbDI3LTkgOSAyNy0yNyA5eiIvPjxwYXRoIGZpbGw9IiNmZmYiIGZpbGwtb3BhY2l0eT0iLjg1IiBkPSJNNzYgNTBsMTgtNSAxIDYtMTcgNXpNMTE3IDQ5bDE2IDQtMSA1LTE3LTR6TTgwIDkzbDE3IDItMSA1LTE2LTJ6Ii8+PHBhdGggc3Ryb2tlPSIjZmZmIiBzdHJva2Utb3BhY2l0eT0iLjUiIHN0cm9rZS13aWR0aD0iNyIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBkPSJNNzQgODBsNiA3OCIvPjxwYXRoIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzFiM2E5YyIgc3Ryb2tlLXdpZHRoPSI2IiBkPSJNNTQgMjZoMTA4Ii8+PC9zdmc+"); }
.c3 { background-image:url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyMjAgMTgwIj48cGF0aCBmaWxsPSIjZDVlNGVlIiBkPSJNNjYgMTY2aDg4bC0xMCAxMkg3NnoiLz48ZWxsaXBzZSBjeD0iMTEwIiBjeT0iMTQ4IiByeD0iMTA0IiByeT0iMjQiIGZpbGw9IiMxYjNhOWMiLz48ZWxsaXBzZSBjeD0iMTEwIiBjeT0iMTQ1IiByeD0iOTUiIHJ5PSIxOSIgZmlsbD0iI2ZmZmZmZiIvPjxwYXRoIGZpbGw9IiNjOTc0MWQiIGQ9Ik0yMCAxMzRjLTYtNDQgMzgtODYgOTAtODZzOTYgNDIgOTAgODZjLTIgMTQtMjAgMTQtMjYgMi0xMC0yMC0zMC0yOC02NC0yOHMtNTQgOC02NCAyOGMtNiAxMi0yNCAxMi0yNi0yeiIvPjxwYXRoIGZpbGw9IiNlNzlhMzUiIGQ9Ik04NCA1MmMxNi02IDM2LTYgNTIgMGwtNiA1OGMtMTQtMy0yNi0zLTQwIDB6TTQ4IDcybDI4LTE3IDQgNTctMjIgOXpNMTcyIDcybC0yOC0xNy00IDU3IDIyIDl6Ii8+PHBhdGggZmlsbD0iI2YyYjU1NCIgZD0iTTk0IDU0cTE2LTQgMzIgMGwtMyAxOHEtMTMtMy0yNiAwek01NiA3NGwxNi0xMCAyIDE4LTEyIDZ6TTE2NCA3NGwtMTYtMTAtMiAxOCAxMiA2eiIvPjxwYXRoIGZpbGw9IiNmZmYxZDYiIHN0cm9rZT0iI2E2NWYxYyIgc3Ryb2tlLXdpZHRoPSIyIiBkPSJNODggNzBxMTItMTAgMjAgMC04IDktMjAgMHpNMTE2IDg0cTEyLTkgMjAgMS0xMCA4LTIwLTF6TTU4IDk4cTktMTIgMTktNC02IDExLTE5IDR6TTE0MiA5NnExMS03IDE4IDQtMTEgNi0xOC00ek05OCA5NnExMC04IDE4IDEtOSA4LTE4LTF6Ii8+PC9zdmc+"); }
.drink h2 { font-size:25px; line-height:1.2; }
.drink p { line-height:1.3; min-height:44px; margin-top:2px; }
.row { display:flex; align-items:center; justify-content:space-between; margin-top:10px; }
.price { font-size:25px; line-height:1.2; }
.add { height:44px; min-width:88px; background:var(--coral); color:#fff; border:0; border-radius:8px; padding:0 18px; font:inherit; font-weight:700; cursor:pointer; }
.add:hover { background:#a92c10; }
.add.done { background:var(--cobalt); }
.pickup { margin-top:16px; background:var(--cobalt); color:#fff; border-radius:8px; padding:13px 22px; font-size:19px; line-height:1.3; }
.checkout { display:none; grid-template-columns:414px 410px 1fr; gap:0 38px; height:calc(100vh - 160px); min-height:452px; }
.order, .kiosk { position:relative; display:flex; flex-direction:column; }
.order { background:linear-gradient(90deg, transparent 54px, var(--cobalt) 54px, var(--cobalt) 74px, transparent 74px, transparent 340px, var(--cobalt) 340px, var(--cobalt) 360px, transparent 360px) 0 40px no-repeat; }
.panel { background:var(--enamel); border:6px solid var(--cobalt); border-radius:14px; padding:16px 24px 18px; }
.panel h2, .kiosk h2 { font-family:Sansita, "Segoe UI", Roboto, sans-serif; font-weight:800; color:var(--cobalt); font-size:33px; line-height:1.2; }
.line { display:grid; grid-template-columns:120px 1fr auto; gap:0 18px; align-items:center; margin-top:8px; padding:10px 14px 0 6px; background:#cdebf2; border-bottom:8px solid var(--cobalt); }
.pic { height:112px; background-position:center bottom; background-size:contain; background-repeat:no-repeat; }
.line b { display:block; font-family:Sansita, "Segoe UI", Roboto, sans-serif; font-weight:800; font-size:25px; line-height:1.2; color:var(--cobalt); }
.line i { display:block; font-style:normal; line-height:1.35; }
.amount { align-self:start; padding-top:2px; font-size:21px; font-weight:700; }
.many .line { grid-template-columns:52px 1fr auto; border-bottom-width:4px; padding-top:5px; margin-top:6px; }
.many .pic { height:52px; } .many .line b { font-size:20px; } .many .line i + i { display:none; }
.detail { display:flex; justify-content:space-between; padding-top:9px; font-size:18px; line-height:1.4; }
.lines + .detail { padding-top:14px; }
.total { display:flex; justify-content:space-between; align-items:baseline; margin-top:10px; padding-top:8px; border-top:2px solid var(--rim); font-weight:700; font-size:23px; }
.sum { font-family:Sansita, "Segoe UI", Roboto, sans-serif; font-size:33px; line-height:1.2; color:var(--cobalt); }
.awning { height:72px; margin:0 -15px; border-top:12px solid var(--cobalt); background:url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA4MCA2NCIgd2lkdGg9IjgwIiBoZWlnaHQ9IjY0Ij48cGF0aCBmaWxsPSIjMWIzYTljIiBkPSJNMCAwaDQwdjQ3cS0yMCAyMi00MCAwek00MCAwaDQwdjQ3cS0yMCAyMi00MCAweiIvPjxwYXRoIGZpbGw9IiNlODUwMmYiIGQ9Ik0wIDBoNDB2NDJxLTIwIDIyLTQwIDB6Ii8+PHBhdGggZmlsbD0iI2ZmZmZmZiIgZD0iTTQwIDBoNDB2NDJxLTIwIDIyLTQwIDB6Ii8+PHBhdGggZmlsbD0iI2Q1ZTRlZSIgZD0iTTQwIDBoNDB2N0g0MHoiLz48cGF0aCBmaWxsPSIjYzUzYTFjIiBkPSJNMCAwaDQwdjdIMHoiLz48L3N2Zz4=") 0 0/80px 64px repeat-x; position:relative; }
.front { flex:1; display:flex; flex-direction:column; margin-top:-18px; padding:28px 20px 0; background:var(--enamel); border:solid var(--cobalt); border-width:0 8px; }
.when { display:grid; grid-template-columns:repeat(3, 1fr); gap:10px; margin:8px 0 16px; }
.when button { height:52px; border:3px solid var(--cobalt); border-radius:8px; background:#fff; color:var(--ink); font:inherit; font-size:20px; font-weight:700; cursor:pointer; }
.when button.on { background:var(--cobalt); color:#fff; }
.hatch { flex:1; display:flex; flex-direction:column; justify-content:center; padding:0 18px 4px; border:8px solid var(--cobalt); border-bottom:0; background:url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA3OCIgd2lkdGg9IjY0IiBoZWlnaHQ9Ijc4Ij48cGF0aCBmaWxsPSIjZmZmZmZmIiBkPSJNOCAyMmg0NmwtNiA1NkgxNHpNODggMjJoNDZsLTYgNTZIOTR6Ii8+PHBhdGggZmlsbD0iI2Q1ZTRlZSIgZD0iTTQyIDIyaDEybC02IDU2aC05ek0xMjIgMjJoMTJsLTYgNTZoLTl6Ii8+PHBhdGggZmlsbD0iIzFiM2E5YyIgZD0iTTQgMTRoNTR2MTFINHpNMTAgNmg0MnY5SDEwek04NCAxNGg1NHYxMUg4NHpNOTAgNmg0MnY5SDkweiIvPjxwYXRoIGZpbGw9IiNlODUwMmYiIGQ9Ik0xMSA0Mmg0MGwtMiAxOEgxM3pNOTEgNDJoNDBsLTIgMThIOTN6Ii8+PC9zdmc+") right 22px bottom/84px auto no-repeat #ffd36b; font-size:18px; line-height:1.3; }
.ready { font-family:Sansita, "Segoe UI", Roboto, sans-serif; font-weight:800; font-size:58px; line-height:1.1; color:var(--cobalt); }
.place { height:60px; margin:0 -28px; background:var(--coral); color:#fff; border:0; border-radius:8px; font:inherit; font-weight:700; font-size:22px; cursor:pointer; position:relative; }
.place:hover { background:#a92c10; }
.where { margin:0 -20px; padding:11px 20px 12px; background:var(--cobalt); color:#fff; font-size:18px; line-height:1.35; }
.gull { margin:0 -40px 0 -26px; background:url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMjAgNDcwIiB3aWR0aD0iMzIwIiBoZWlnaHQ9IjQ3MCI+PHBhdGggZmlsbD0ibm9uZSIgc3Ryb2tlPSIjZmZmZmZmIiBzdHJva2Utd2lkdGg9IjgiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgZD0iTTE5MCA0MHEyMC0yMiA0MCAwIDIwLTIyIDQwIDBNMjUwIDk2cTE0LTE1IDI4IDAgMTQtMTUgMjggMCIvPjxwYXRoIGZpbGw9IiMxYjNhOWMiIGQ9Ik05OCAzMzBoMTA0djE0MEg5OHoiLz48cGF0aCBmaWxsPSIjMjQ1MTlhIiBkPSJNMTc0IDMzMGgyOHYxNDBoLTI4eiIvPjxwYXRoIGZpbGw9IiMwZjI1NmIiIGQ9Ik05OCAzNzJoMTA0djE0SDk4ek05OCAzOTZoMTA0djE0SDk4eiIvPjxwYXRoIGZpbGw9IiMxYjNhOWMiIGQ9Ik04MCAzMDRoMTQwdjI4SDgweiIvPjxwYXRoIHN0cm9rZT0iI2U4NTAyZiIgc3Ryb2tlLXdpZHRoPSI4IiBkPSJNMTQwIDI1OHY0NE0xNjggMjU4djQ0Ii8+PHBhdGggZmlsbD0iI2U4NTAyZiIgZD0iTTExOCAyOTZoMzB2OWgtMzB6TTE0NiAyOTZoMzB2OWgtMzB6Ii8+PHBhdGggZmlsbD0iIzFiM2E5YyIgZD0iTTIyNiAyMTRsODggMTAtMjAgMTAgMTIgMTQtOTAtNnoiLz48cGF0aCBmaWxsPSIjZmZmZmZmIiBkPSJNNjQgMTI4Yy00LTQ2IDcyLTU4IDg0LTggOCAzOCA2MiA2MCAxMjAgMTA0LTQ0IDM0LTEwNCA0OC0xNDYgMzQtNTItMTgtNTQtODItNTgtMTMweiIvPjxwYXRoIGZpbGw9IiNkNWU0ZWUiIGQ9Ik0xMjggMTcyYzQ2LTIgOTYgMjggMTQwIDUyLTU2IDI2LTEzMiAyMC0xNDAtNTJ6Ii8+PHBhdGggZmlsbD0ibm9uZSIgc3Ryb2tlPSIjYTljM2Q2IiBzdHJva2Utd2lkdGg9IjUiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgZD0iTTE1NiAyMDRxMzQgMTggNzIgMjAiLz48cGF0aCBmaWxsPSIjZTg1MDJmIiBkPSJNNjYgMTE0bC00NCAxNCA2IDEwIDQwIDB6Ii8+PHBhdGggZmlsbD0iI2M1M2ExYyIgZD0iTTIyIDEyOGw0NiAzdjdIMjh6Ii8+PGNpcmNsZSBjeD0iOTYiIGN5PSIxMTYiIHI9IjciIGZpbGw9IiMxNDIzNWEiLz48cGF0aCBmaWxsPSIjMjIyNTJlIiBkPSJNOTYgMjA2bDEwLTUgNiA4LTggNy05LTN6TTIwNiAxOTZsNy0zIDQgNi04IDR6Ii8+PC9zdmc+") center bottom/auto min(100%, 450px) no-repeat; }
body.at-checkout { background:linear-gradient(#24519a, #24519a) 0 calc(100% - 52px)/100% 22px no-repeat, url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMjAgNjQiIHdpZHRoPSIzMjAiIGhlaWdodD0iNjQiPjxwYXRoIGZpbGw9IiMyZjg2YTYiIGQ9Ik0wIDBoMzIwdjY0SDB6Ii8+PHBhdGggZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2ZjNGQ2IiBzdHJva2Utd2lkdGg9IjQiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgZD0iTTYwIDIycTEyLTggMjQgMHQyNCAwIi8+PHBhdGggZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2ZjNGQ2IiBzdHJva2Utd2lkdGg9IjQiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgZD0iTTIxMCAxOHExMi04IDI0IDB0MjQgMCIvPjxwYXRoIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzdmYzRkNiIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiIGQ9Ik0xMzAgNDRxMTItOCAyNCAwdDI0IDAiLz48cGF0aCBmaWxsPSJub25lIiBzdHJva2U9IiM3ZmM0ZDYiIHN0cm9rZS13aWR0aD0iNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBkPSJNMjUwIDUwcTEyLTggMjQgMHQyNCAwIi8+PHBhdGggZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2ZjNGQ2IiBzdHJva2Utd2lkdGg9IjQiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgZD0iTTEwIDUycTEyLTggMjQgMHQyNCAwIi8+PHBhdGggZmlsbD0iIzBmMjU2YiIgZD0iTTMwIDBoMTZ2NjRIMzB6TTE5MCAwaDE2djY0aC0xNnoiLz48L3N2Zz4=") 0 100%/290px 58px repeat-x var(--wall); }
body.at-checkout .wrap { padding-top:12px; padding-bottom:0; }
body.at-checkout .menu-view { display:none; }
body.at-checkout .checkout { display:grid; }
@media (max-width:900px) { .nav { display:none; } .menu { grid-template-columns:1fr 1fr; background:none; } .drink { background:linear-gradient(transparent 172px, var(--cobalt) 172px, var(--cobalt) 184px, var(--enamel) 184px); } .checkout { grid-template-columns:1fr 1fr; gap:0 34px; } .gull { display:none; } .line { grid-template-columns:92px 1fr auto; gap:0 12px; } .pic { height:88px; } }
@media (max-width:560px) { .top { flex-wrap:wrap; padding:10px 16px; } .wrap { padding:12px 16px 24px; } h1 { font-size:44px; } .menu { grid-template-columns:1fr; } .checkout { grid-template-columns:1fr; height:auto; gap:24px; } .order { background:none; } .awning { margin:0 -8px; } .front { min-height:370px; } .place { margin:0 -16px; } body.at-checkout .wrap { padding-bottom:74px; } }
`;

const drink = (n, name, desc, price, extra = '') =>
  `<article class="drink"><div class="cup c${n}"></div><h2>${name}</h2><p>${desc}</p>` +
  `<div class="row"><span class="price">$${price}</span><button class="add${extra}" type="button">Add</button></div></article>`;

export const HEADER = `<header class="top">
<div class="logo"><span class="mark"></span>Tin Gull Coffee</div>
<nav class="nav"><span>Menu</span><span>Locations</span><span>Rewards</span></nav>
<button class="cart" type="button">Cart <span class="cart-count">0</span></button>
</header>`;

export const MENU = `<section class="menu-view">
<h1>Order ahead</h1>
<p class="sub">Pick it up at Pier 4 in about ten minutes. Roasted on the waterfront.</p>
<div class="menu">
${drink(0, 'Flat white', 'Double ristretto, steamed whole milk.', '4.50', ' add-flat')}
${drink(1, 'Matcha latte', 'Ceremonial grade, oat milk.', '5.25')}
${drink(2, 'Cold brew', 'Steeped 18 hours, poured over ice.', '4.75')}
${drink(3, 'Almond croissant', 'Baked this morning, twice.', '3.95')}
</div>
<div class="pickup"><span>Pickup at <strong>Pier 4</strong>, open until 6 pm. Ready in about <strong>10 min</strong>.</span></div>
</section>`;

const CHECKOUT = `<section class="checkout">
<div class="order"><div class="panel summary"><h2>Your order</h2><div class="lines"></div>
<div class="detail"><span>Name on the cup</span><strong>Maya</strong></div><div class="detail"><span>Pay with</span><strong>Card ending 4417</strong></div>
<div class="total"><span>Total</span><span class="sum">$0.00</span></div></div></div>
<div class="kiosk"><div class="awning"></div><div class="front"><h2>Pickup time</h2>
<div class="when"><button class="on" type="button" aria-pressed="true" data-at="10:40">10 min</button><button type="button" aria-pressed="false" data-at="10:50">20 min</button><button type="button" aria-pressed="false" data-at="11:00">30 min</button></div>
<div class="hatch"><span>Ready at</span><span class="ready" aria-live="polite">10:40</span></div>
<button class="place" type="button">Place order</button>
<p class="where"><strong>Pier 4 kiosk</strong>, open until 6 pm</p></div></div>
<div class="gull"></div>
</section>`;

// The live page's own fonts. A board share may load none (board.go allows only
// data:image in url()), so the snapshot falls back to the system sans.
const face = (family, weight, file) => `@font-face { font-family:${family}; src:url(/fonts/${file}.woff2) format("woff2"); font-weight:${weight}; font-display:block; }`;
const FONTS = [face('Sansita', 800, 'sansita'), face('Mukta', 500, 'mukta-500'), face('Mukta', 700, 'mukta-700')].join('\n');

// The published snapshot: the menu page as it first loads.
export const SNAPSHOT = `${HEADER}
<main class="wrap">
${MENU}
</main>`;

const page = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Tin Gull Coffee · Order ahead</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
${FONTS}
${CSS}</style></head><body>
${HEADER}
<main class="wrap">
${MENU}
${CHECKOUT}
</main>
<script>
  const cart = [];
  const $ = (s) => document.querySelector(s);
  const OPTIONS = {
    'Flat white': ['8 oz, hot', 'Double ristretto', 'Whole milk'],
    'Matcha latte': ['12 oz, hot', 'Oat milk', 'Lightly sweet'],
    'Cold brew': ['16 oz, over ice', 'No sugar'],
    'Almond croissant': ['Warmed', 'In a bag'],
  };
  const money = (n) => '$' + n.toFixed(2);
  function render() {
    $('.cart-count').textContent = cart.length;
    document.body.classList.toggle('at-checkout', location.pathname === '/checkout');
    const kinds = [...new Set(cart.map((c) => c.name))].map((name) => cart.filter((c) => c.name === name));
    $('.lines').classList.toggle('many', kinds.length > 1);
    $('.lines').innerHTML = kinds.map((same) => '<div class="line"><span class="pic ' + same[0].pic + '"></span><span><b>' + same[0].name + '</b>' +
      OPTIONS[same[0].name].map((o) => '<i>' + o + '</i>').join('') + '</span><span class="amount">' + (same.length > 1 ? same.length + ' for ' : '') + money(same.length * same[0].price) + '</span></div>').join('') ||
      '<p class="detail">Nothing yet</p>';
    $('.sum').textContent = money(cart.reduce((a, c) => a + c.price, 0));
  }
  document.querySelectorAll('.add').forEach((b) => b.addEventListener('click', () => {
    const card = b.closest('.drink');
    cart.push({pic: card.querySelector('.cup').classList[1], name: card.querySelector('h2').textContent, price: Number(card.querySelector('.price').textContent.slice(1))});
    b.textContent = 'Added'; b.classList.add('done');
    render();
  }));
  $('.cart').addEventListener('click', () => { history.pushState({}, '', '/checkout'); render(); });
  document.querySelectorAll('.when button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.when button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
    $('.ready').textContent = b.dataset.at;
  }));
  addEventListener('popstate', render);
  render();
</script>
</body></html>`;

// Run as a server only when executed directly (the segment imports the markup
// above to publish the snapshot).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  http.createServer((req, res) => {
    const font = /^\/fonts\/([a-z0-9-]+\.woff2)$/.exec(req.url);
    if (font && fs.existsSync(path.join(here, 'fonts', font[1]))) {
      res.writeHead(200, {'Content-Type': 'font/woff2', 'Cache-Control': 'no-store'});
      res.end(fs.readFileSync(path.join(here, 'fonts', font[1])));
      return;
    }
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(page);
  }).listen(PORT, '127.0.0.1', () => console.log(`walkthrough-tour upstream on ${PORT}`));
}
