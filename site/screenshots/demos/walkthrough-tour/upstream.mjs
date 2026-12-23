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
.checkout { display:none; grid-template-columns:1.4fr 1fr; gap:22px; padding-top:16px; }
.panel { background:var(--enamel); border:6px solid var(--cobalt); border-radius:14px; padding:18px 24px 22px; }
.panel h2 { font-size:29px; line-height:1.2; margin-bottom:8px; }
.line { display:flex; justify-content:space-between; padding:12px 0; border-bottom:2px solid var(--rim); font-size:19px; }
.total { display:flex; justify-content:space-between; padding-top:14px; font-weight:700; font-size:23px; }
.when { display:grid; grid-template-columns:repeat(3,1fr); gap:10px; margin:6px 0 18px; }
.when span { border:2px solid var(--cobalt); border-radius:8px; padding:10px; text-align:center; font-weight:700; }
.when span.on { background:var(--cobalt); color:#fff; }
.place { width:100%; height:52px; background:var(--coral); color:#fff; border:0; border-radius:8px; font:inherit; font-weight:700; font-size:20px; cursor:pointer; }
.place:hover { background:#a92c10; }
body.at-checkout { background:url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMjAwIDIyMCI+PHBhdGggZmlsbD0iIzJmODZhNiIgZD0iTTAgMTYwaDEyMDB2NjBIMHoiLz48cGF0aCBmaWxsPSJub25lIiBzdHJva2U9IiM3ZmM0ZDYiIHN0cm9rZS13aWR0aD0iNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBkPSJNMCAxNzZxMTItOCAyNCAwdDI0IDAiLz48cGF0aCBmaWxsPSJub25lIiBzdHJva2U9IiM3ZmM0ZDYiIHN0cm9rZS13aWR0aD0iNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBkPSJNMTczIDIwNXExMi04IDI0IDB0MjQgMCIvPjxwYXRoIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzdmYzRkNiIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiIGQ9Ik0zNDYgMTk2cTEyLTggMjQgMHQyNCAwIi8+PHBhdGggZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2ZjNGQ2IiBzdHJva2Utd2lkdGg9IjQiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgZD0iTTUxOSAxODdxMTItOCAyNCAwdDI0IDAiLz48cGF0aCBmaWxsPSJub25lIiBzdHJva2U9IiM3ZmM0ZDYiIHN0cm9rZS13aWR0aD0iNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBkPSJNNjkyIDE3OHExMi04IDI0IDB0MjQgMCIvPjxwYXRoIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzdmYzRkNiIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiIGQ9Ik04NjUgMjA3cTEyLTggMjQgMHQyNCAwIi8+PHBhdGggZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2ZjNGQ2IiBzdHJva2Utd2lkdGg9IjQiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgZD0iTTEwMzggMTk4cTEyLTggMjQgMHQyNCAwIi8+PHBhdGggZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2ZjNGQ2IiBzdHJva2Utd2lkdGg9IjQiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgZD0iTTMxIDE4OXExMi04IDI0IDB0MjQgMCIvPjxwYXRoIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzdmYzRkNiIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiIGQ9Ik0yMDQgMTgwcTEyLTggMjQgMHQyNCAwIi8+PHBhdGggZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2ZjNGQ2IiBzdHJva2Utd2lkdGg9IjQiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgZD0iTTM3NyAyMDlxMTItOCAyNCAwdDI0IDAiLz48cGF0aCBmaWxsPSJub25lIiBzdHJva2U9IiM3ZmM0ZDYiIHN0cm9rZS13aWR0aD0iNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBkPSJNNTUwIDIwMHExMi04IDI0IDB0MjQgMCIvPjxwYXRoIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzdmYzRkNiIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiIGQ9Ik03MjMgMTkxcTEyLTggMjQgMHQyNCAwIi8+PHBhdGggZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2ZjNGQ2IiBzdHJva2Utd2lkdGg9IjQiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgZD0iTTg5NiAxODJxMTItOCAyNCAwdDI0IDAiLz48cGF0aCBmaWxsPSJub25lIiBzdHJva2U9IiM3ZmM0ZDYiIHN0cm9rZS13aWR0aD0iNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBkPSJNMTA2OSAyMTFxMTItOCAyNCAwdDI0IDAiLz48cGF0aCBmaWxsPSJub25lIiBzdHJva2U9IiM3ZmM0ZDYiIHN0cm9rZS13aWR0aD0iNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBkPSJNNjIgMjAycTEyLTggMjQgMHQyNCAwIi8+PHBhdGggZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2ZjNGQ2IiBzdHJva2Utd2lkdGg9IjQiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgZD0iTTIzNSAxOTNxMTItOCAyNCAwdDI0IDAiLz48cGF0aCBmaWxsPSJub25lIiBzdHJva2U9IiM3ZmM0ZDYiIHN0cm9rZS13aWR0aD0iNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBkPSJNNDA4IDE4NHExMi04IDI0IDB0MjQgMCIvPjxwYXRoIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzdmYzRkNiIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiIGQ9Ik01ODEgMjEzcTEyLTggMjQgMHQyNCAwIi8+PHBhdGggZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2ZjNGQ2IiBzdHJva2Utd2lkdGg9IjQiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgZD0iTTc1NCAyMDRxMTItOCAyNCAwdDI0IDAiLz48cGF0aCBmaWxsPSJub25lIiBzdHJva2U9IiM3ZmM0ZDYiIHN0cm9rZS13aWR0aD0iNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBkPSJNOTI3IDE5NXExMi04IDI0IDB0MjQgMCIvPjxwYXRoIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzdmYzRkNiIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiIGQ9Ik0xMTAwIDE4NnExMi04IDI0IDB0MjQgMCIvPjxwYXRoIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzdmYzRkNiIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiIGQ9Ik05MyAxNzdxMTItOCAyNCAwdDI0IDAiLz48cGF0aCBmaWxsPSIjMjQ1MTlhIiBkPSJNNTAwIDEzOGg3MDB2MThINTAweiIvPjxwYXRoIGZpbGw9IiMwZjI1NmIiIGQ9Ik01MjAgMTUwaDEydjcwaC0xMnoiLz48cGF0aCBmaWxsPSIjMGYyNTZiIiBkPSJNNTg0IDE1MGgxMnY3MGgtMTJ6Ii8+PHBhdGggZmlsbD0iIzBmMjU2YiIgZD0iTTY0OCAxNTBoMTJ2NzBoLTEyeiIvPjxwYXRoIGZpbGw9IiMwZjI1NmIiIGQ9Ik03MTIgMTUwaDEydjcwaC0xMnoiLz48cGF0aCBmaWxsPSIjMGYyNTZiIiBkPSJNNzc2IDE1MGgxMnY3MGgtMTJ6Ii8+PHBhdGggZmlsbD0iIzBmMjU2YiIgZD0iTTg0MCAxNTBoMTJ2NzBoLTEyeiIvPjxwYXRoIGZpbGw9IiMwZjI1NmIiIGQ9Ik05MDQgMTUwaDEydjcwaC0xMnoiLz48cGF0aCBmaWxsPSIjMGYyNTZiIiBkPSJNOTY4IDE1MGgxMnY3MGgtMTJ6Ii8+PHBhdGggZmlsbD0iIzBmMjU2YiIgZD0iTTEwMzIgMTUwaDEydjcwaC0xMnoiLz48cGF0aCBmaWxsPSIjMGYyNTZiIiBkPSJNMTA5NiAxNTBoMTJ2NzBoLTEyeiIvPjxwYXRoIGZpbGw9IiNmZmZmZmYiIGQ9Ik04MzAgNThoMTg4djgwSDgzMHoiLz48cGF0aCBmaWxsPSIjMWIzYTljIiBkPSJNODQ2IDgwaDEwMHYzNEg4NDZ6TTk2MiA4MGg0MnY1OGgtNDJ6Ii8+PHBhdGggZmlsbD0iI2U4NTAyZiIgZD0iTTgzOCAxMTRoMTE2djhIODM4eiIvPjxwYXRoIGZpbGw9IiNmZmQzNmIiIGQ9Ik04NTIgODZoODh2MjhoLTg4eiIvPjxwYXRoIGZpbGw9IiNmZmZmZmYiIGQ9Ik04NjYgOTRoMTZsLTIgMjBoLTEyek04OTYgOTRoMTZsLTIgMjBoLTEyeiIvPjxwYXRoIGZpbGw9IiMxYjNhOWMiIGQ9Ik04NjYgOTRoMTZ2NGgtMTZ6TTg5NiA5NGgxNnY0aC0xNnpNODE0IDQwaDIyMHYxMEg4MTR6Ii8+PHBhdGggZmlsbD0iI2U4NTAyZiIgZD0iTTgyMCA0OGgyNnYyNnEtMTMgMTQtMjYgMHoiLz48cGF0aCBmaWxsPSIjZmZmZmZmIiBkPSJNODQ2IDQ4aDI2djI2cS0xMyAxNC0yNiAweiIvPjxwYXRoIGZpbGw9IiNlODUwMmYiIGQ9Ik04NzIgNDhoMjZ2MjZxLTEzIDE0LTI2IDB6Ii8+PHBhdGggZmlsbD0iI2ZmZmZmZiIgZD0iTTg5OCA0OGgyNnYyNnEtMTMgMTQtMjYgMHoiLz48cGF0aCBmaWxsPSIjZTg1MDJmIiBkPSJNOTI0IDQ4aDI2djI2cS0xMyAxNC0yNiAweiIvPjxwYXRoIGZpbGw9IiNmZmZmZmYiIGQ9Ik05NTAgNDhoMjZ2MjZxLTEzIDE0LTI2IDB6Ii8+PHBhdGggZmlsbD0iI2U4NTAyZiIgZD0iTTk3NiA0OGgyNnYyNnEtMTMgMTQtMjYgMHoiLz48cGF0aCBmaWxsPSIjZmZmZmZmIiBkPSJNMTAwMiA0OGgyNnYyNnEtMTMgMTQtMjYgMHoiLz48cGF0aCBzdHJva2U9IiMxYjNhOWMiIHN0cm9rZS13aWR0aD0iNSIgZD0iTTExMTAgMTM4VjUyIi8+PHBhdGggZmlsbD0iI2U4NTAyZiIgZD0iTTExMTIgNTRsNDQgMTMtNDQgMTN6Ii8+PHBhdGggZmlsbD0iIzFiM2E5YyIgZD0iTTU5MCAxMzh2LTIwaC03di05aDI2djloLTd2MjB6TTcxMCAxMzh2LTIwaC03di05aDI2djloLTd2MjB6Ii8+PHBhdGggZmlsbD0iI2ZmZmZmZiIgZD0iTTU2NiAxMDhjMTQgMiAyMC0yIDI2LTEwIDMtNyA3LTExIDEzLTEwbDYgNCA3IDItOCAyYy0xIDktOSAxNS0yMiAxNS0xMSAwLTE3IDAtMjItM3oiLz48cGF0aCBmaWxsPSIjZTg1MDJmIiBkPSJNNjExIDkxbDkgMy0xMCAyeiIvPjxwYXRoIGZpbGw9Im5vbmUiIHN0cm9rZT0iI2ZmZmZmZiIgc3Ryb2tlLXdpZHRoPSI2IiBzdHJva2UtbGluZWNhcD0icm91bmQiIGQ9Ik0yMjYgNjJxMTgtMTggMzQgMCAxNi0xOCAzNCAwTTM1MiAxMDRxMTItMTIgMjMgMCAxMS0xMiAyMyAwIi8+PC9zdmc+") center bottom/max(100%, 800px) auto no-repeat var(--wall); }
body.at-checkout .menu-view { display:none; }
body.at-checkout .checkout { display:grid; }
@media (max-width:900px) { .nav { display:none; } .menu { grid-template-columns:1fr 1fr; background:none; } .drink { background:linear-gradient(transparent 172px, var(--cobalt) 172px, var(--cobalt) 184px, var(--enamel) 184px); } .checkout { grid-template-columns:1fr; } }
@media (max-width:560px) { .top { flex-wrap:wrap; padding:10px 16px; } .wrap { padding:12px 16px 24px; } h1 { font-size:44px; } .menu { grid-template-columns:1fr; } }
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
<div class="panel summary"><h2>Your order</h2><div class="lines"></div><div class="total"><span>Total</span><span class="sum">$0.00</span></div></div>
<div class="panel"><h2>Pickup time</h2><div class="when"><span class="on">10 min</span><span>20 min</span><span>30 min</span></div><button class="place" type="button">Place order</button></div>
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
  const money = (n) => '$' + n.toFixed(2);
  function render() {
    $('.cart-count').textContent = cart.length;
    document.body.classList.toggle('at-checkout', location.pathname === '/checkout');
    $('.lines').innerHTML = cart.map((c) => '<div class="line"><span>' + c.name + '</span><span>' + money(c.price) + '</span></div>').join('') ||
      '<div class="line"><span>Nothing yet</span><span></span></div>';
    $('.sum').textContent = money(cart.reduce((a, c) => a + c.price, 0));
  }
  document.querySelectorAll('.add').forEach((b) => b.addEventListener('click', () => {
    const card = b.closest('.drink');
    cart.push({name: card.querySelector('h2').textContent, price: Number(card.querySelector('.price').textContent.slice(1))});
    b.textContent = 'Added'; b.classList.add('done');
    render();
  }));
  $('.cart').addEventListener('click', () => { history.pushState({}, '', '/checkout'); render(); });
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
