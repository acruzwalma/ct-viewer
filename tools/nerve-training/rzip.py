# Read chosen files out of a very large zip on a web server without downloading the whole of it.
import io, sys, zipfile, urllib.request, json, os, time
URL = 'https://huggingface.co/datasets/XXCHENZm/ToothFairy2/resolve/main/ToothFairy2.zip'
class Remote(io.RawIOBase):
    def __init__(self, url):
        self.url = url; self.pos = 0; self.cache = {}
        r = urllib.request.urlopen(urllib.request.Request(url, headers={'Range': 'bytes=0-0'}), timeout=60)
        self.final = r.geturl(); self.size = int(r.headers['Content-Range'].split('/')[1]); r.close()
    def seekable(self): return True
    def readable(self): return True
    def tell(self): return self.pos
    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off; return self.pos
    def read(self, n=-1):
        if n < 0: n = self.size - self.pos
        n = min(n, self.size - self.pos)
        if n <= 0: return b''
        out = self.get(self.pos, self.pos + n - 1); self.pos += len(out); return out
    def readinto(self, b):
        d = self.read(len(b)); b[:len(d)] = d; return len(d)
    def get(self, a, b):
        # small reads come out of cached blocks of 4 MB, large ones straight from the server
        if b - a < (1 << 20):
            blk = a >> 22
            if blk not in self.cache:
                if len(self.cache) > 8: self.cache.clear()
                self.cache[blk] = self.fetch(blk << 22, min(self.size, (blk + 1) << 22) - 1)
            d = self.cache[blk][a - (blk << 22): b - (blk << 22) + 1]
            if len(d) < b - a + 1: d += self.get(a + len(d), b)
            return d
        return self.fetch(a, b)
    def fetch(self, a, b):
        for attempt in range(5):
            try:
                r = urllib.request.urlopen(urllib.request.Request(self.url, headers={'Range': f'bytes={a}-{b}'}), timeout=120)
                d = r.read(); r.close()
                if len(d) == b - a + 1: return d
            except Exception as e:
                err = e
            time.sleep(2 * (attempt + 1))
        raise IOError(f'range {a}-{b} failed')
if __name__ == '__main__':
    out = sys.argv[1]; want = sys.argv[2:]
    z = zipfile.ZipFile(io.BufferedReader(Remote(URL), 1 << 20))
    if not want:
        names = [(i.filename, i.file_size, i.compress_size) for i in z.infolist()]
        json.dump(names, open(os.path.join(out, 'listing.json'), 'w')); print(len(names), 'entries')
    for w in want:
        dst = os.path.join(out, os.path.basename(w))
        if os.path.exists(dst): continue
        with z.open(w) as src, open(dst + '.part', 'wb') as f:
            while True:
                chunk = src.read(1 << 22)
                if not chunk: break
                f.write(chunk)
        os.rename(dst + '.part', dst); print('got', w, os.path.getsize(dst) >> 20, 'MB', flush=True)
