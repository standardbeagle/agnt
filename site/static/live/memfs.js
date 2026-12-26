// The file system the engine's Go runtime calls: a tree in memory, gone when
// the tab closes. The calls and callback shapes are Go's syscall/fs_js.go.
(function () {
  'use strict';
  const C = { O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_CREAT: 64, O_EXCL: 128, O_TRUNC: 512, O_APPEND: 1024, O_DIRECTORY: 65536 };
  const DIR = 0o040000, FILE = 0o100000;
  let ino = 1;
  const node = (mode) => ({ ino: ino++, mode, mtimeMs: Date.now(), kids: mode & DIR ? new Map() : null, data: new Uint8Array(0), size: 0 });
  const root = node(DIR | 0o755);
  const open = new Map();
  let nextFD = 10, line = '';

  const fail = (code) => Object.assign(new Error(code), { code });
  const parts = (p) => {
    const out = [];
    for (const s of p.split('/')) if (s === '..') out.pop(); else if (s && s !== '.') out.push(s);
    return out;
  };
  const find = (p) => {
    let n = root;
    for (const s of parts(p)) {
      if (!n.kids) throw fail('ENOTDIR');
      if (!(n = n.kids.get(s))) throw fail('ENOENT');
    }
    return n;
  };
  const parent = (p) => {
    const s = parts(p), name = s.pop();
    if (!name) throw fail('EINVAL');
    const dir = find(s.join('/'));
    if (!dir.kids) throw fail('ENOTDIR');
    return [dir, name];
  };
  const stat = (n) => ({
    dev: 1, ino: n.ino, mode: n.mode, nlink: 1, uid: 0, gid: 0, rdev: 0, size: n.size, blksize: 4096,
    blocks: Math.ceil(n.size / 512), atimeMs: n.mtimeMs, mtimeMs: n.mtimeMs, ctimeMs: n.mtimeMs, isDirectory: () => !!n.kids,
  });
  const resize = (n, size) => {
    if (size > n.data.length) { const d = new Uint8Array(Math.max(size, n.data.length * 2)); d.set(n.data.subarray(0, n.size)); n.data = d; }
    if (size < n.size) n.data.fill(0, size, n.size);
    n.size = size;
  };
  const handle = (fd) => { const f = open.get(fd); if (!f) throw fail('EBADF'); return f; };
  // Every call answers through a callback, later: Go expects no reentry.
  const call = (fn) => (...a) => {
    const cb = a.pop();
    let r, err = null;
    try { r = fn(...a); } catch (e) { if (!e.code) throw e; err = e; }
    queueMicrotask(() => cb(err, r));
  };

  globalThis.fs = {
    constants: C,
    writeSync(fd, buf) {
      line += new TextDecoder().decode(buf);
      const at = line.lastIndexOf('\n');
      if (at >= 0) { console.log(line.slice(0, at)); line = line.slice(at + 1); }
      return buf.length;
    },
    write: call((fd, buf, off, len, pos) => {
      if (fd === 1 || fd === 2) return globalThis.fs.writeSync(fd, buf.subarray(off, off + len));
      const f = handle(fd), at = pos !== null ? pos : f.append ? f.n.size : f.pos;
      if (at + len > f.n.size) resize(f.n, at + len);
      f.n.data.set(buf.subarray(off, off + len), at);
      f.n.mtimeMs = Date.now();
      if (pos === null) f.pos = at + len;
      return len;
    }),
    read: call((fd, buf, off, len, pos) => {
      const f = handle(fd), at = pos !== null ? pos : f.pos;
      const got = f.n.data.subarray(at, Math.min(at + len, f.n.size));
      buf.set(got, off);
      if (pos === null) f.pos = at + got.length;
      return got.length;
    }),
    open: call((p, flags, mode) => {
      let n;
      try {
        n = find(p);
        if (flags & C.O_CREAT && flags & C.O_EXCL) throw fail('EEXIST');
      } catch (e) {
        if (e.code !== 'ENOENT' || !(flags & C.O_CREAT)) throw e;
        const [dir, name] = parent(p);
        dir.kids.set(name, (n = node(FILE | (mode & 0o777))));
      }
      if (n.kids && flags & 3) throw fail('EISDIR');
      if (!n.kids && flags & C.O_DIRECTORY) throw fail('ENOTDIR');
      if (flags & C.O_TRUNC) resize(n, 0);
      open.set(++nextFD, { n, pos: 0, append: !!(flags & C.O_APPEND) });
      return nextFD;
    }),
    close: call((fd) => { handle(fd); open.delete(fd); }),
    stat: call((p) => stat(find(p))),
    lstat: call((p) => stat(find(p))),
    fstat: call((fd) => stat(handle(fd).n)),
    mkdir: call((p, mode) => {
      if (!parts(p).length) throw fail('EEXIST');
      const [dir, name] = parent(p);
      if (dir.kids.has(name)) throw fail('EEXIST');
      dir.kids.set(name, node(DIR | (mode & 0o777)));
    }),
    readdir: call((p) => { const n = find(p); if (!n.kids) throw fail('ENOTDIR'); return [...n.kids.keys()]; }),
    unlink: call((p) => { if (find(p).kids) throw fail('EISDIR'); const [dir, name] = parent(p); dir.kids.delete(name); }),
    rmdir: call((p) => {
      const n = find(p);
      if (!n.kids) throw fail('ENOTDIR');
      if (n.kids.size) throw fail('ENOTEMPTY');
      const [dir, name] = parent(p); dir.kids.delete(name);
    }),
    rename: call((from, to) => {
      const n = find(from), [a, x] = parent(from), [b, y] = parent(to);
      a.kids.delete(x); b.kids.set(y, n);
    }),
    truncate: call((p, size) => resize(find(p), size)),
    ftruncate: call((fd, size) => resize(handle(fd).n, size)),
    chmod: call((p, mode) => { const n = find(p); n.mode = (n.mode & ~0o777) | (mode & 0o777); }),
    fchmod: call((fd, mode) => { const n = handle(fd).n; n.mode = (n.mode & ~0o777) | (mode & 0o777); }),
    utimes: call((p, a, m) => { find(p).mtimeMs = m * 1000; }),
    chown: call(() => {}), fchown: call(() => {}), lchown: call(() => {}), fsync: call(() => {}),
    readlink: call((p) => { find(p); throw fail('EINVAL'); }),
    link: call(() => { throw fail('ENOSYS'); }),
    symlink: call(() => { throw fail('ENOSYS'); }),
  };
  globalThis.process = {
    getuid: () => 0, getgid: () => 0, geteuid: () => 0, getegid: () => 0, getgroups: () => [], pid: 1, ppid: 1,
    umask: () => 0o22, cwd: () => '/', chdir() {},
  };
  globalThis.path = { resolve: (...a) => '/' + parts(a.reduce((x, y) => (y.startsWith('/') ? y : x + '/' + y), '/')).join('/') };
  root.kids.set('tmp', node(DIR | 0o777));
})();
