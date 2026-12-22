# Fetch chosen files out of the big archive with one request per file, waiting politely when the server asks.
import sys, os, io, json, time, zlib, struct, zipfile, urllib.request, urllib.error
S = '/tmp/claude-0/s/353964238383/scratchpad/tf2/'
URL = 'https://huggingface.co/datasets/XXCHENZm/ToothFairy2/resolve/main/ToothFairy2.zip'
def get(a, b, into=None):
    for attempt in range(12):
        try:
            r = urllib.request.urlopen(urllib.request.Request(URL, headers={'Range': f'bytes={a}-{b}'}), timeout=180)
            if into is None:
                d = r.read(); r.close()
                if len(d) == b - a + 1: return d
            else:
                n = 0
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk: break
                    into(chunk); n += len(chunk)
                r.close()
                if n == b - a + 1: return n
                raise IOError('short read')
        except urllib.error.HTTPError as e:
            wait = int(e.headers.get('Retry-After') or 0) if e.code == 429 else 0
            time.sleep(max(wait, 20 * (attempt + 1)) + 3)
            if into is not None: raise
        except Exception:
            time.sleep(10 * (attempt + 1))
            if into is not None: raise
    raise IOError(f'range {a}-{b} failed')
def index():
    p = S + 'data/index.json'
    if os.path.exists(p): return json.load(open(p))
    sys.path.insert(0, '/tmp/claude-0/s/353964238383/scratchpad/tf2tools'); import rzip
    z = zipfile.ZipFile(io.BufferedReader(rzip.Remote(URL), 1 << 20)); idx = {i.filename: [i.header_offset, i.compress_size, i.file_size, i.compress_type] for i in z.infolist()}
    json.dump(idx, open(p, 'w')); return idx
if __name__ == '__main__':
    idx = index(); out = sys.argv[1]
    for w in sys.argv[2:]:
        dst = os.path.join(out, os.path.basename(w))
        if os.path.exists(dst): continue
        off, csize, size, method = idx[w]; head = 30 + len(w.encode()) + 64
        for attempt in range(4):
            try:
                dec = zlib.decompressobj(-15) if method == 8 else None; state = {'skip': None, 'buf': b''}
                with open(dst + '.part', 'wb') as f:
                    def into(chunk):
                        if state['skip'] is None:
                            state['buf'] += chunk
                            if len(state['buf']) < 30: return
                            n, m = struct.unpack('<HH', state['buf'][26:30]); need = 30 + n + m
                            if len(state['buf']) < need: return
                            chunk = state['buf'][need:]; state['skip'] = need; state['left'] = csize
                        chunk = chunk[:state['left']]; state['left'] -= len(chunk)
                        if chunk: f.write(dec.decompress(chunk) if dec else chunk)
                    get(off, off + head + csize + 300 - 1, into)
                    if dec: f.write(dec.flush())
                if os.path.getsize(dst + '.part') != size: raise IOError('wrong size')
                os.rename(dst + '.part', dst); break
            except Exception as e:
                err = e; time.sleep(30 * (attempt + 1))
        else:
            raise SystemExit(f'failed {w}: {err}')
