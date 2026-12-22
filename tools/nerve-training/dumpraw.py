# A captured block back as the raw arrays the worker is handed, for running the worker outside the browser.
import sys, json, numpy as np
S = '/tmp/claude-0/s/353964238383/scratchpad/tf2/'
for name in sys.argv[1:]:
    z = np.load(f'{S}blocks/{name}.npz'); m = json.loads(str(z['meta'])); n = m['ns'] * m['nh'] * m['nd']
    z['values'].astype('<i2').tofile(f'{S}raw/{name}.i16'); np.unpackbits(z['jaw'])[:n].astype(np.uint8).tofile(f'{S}raw/{name}.u8'); json.dump(m, open(f'{S}raw/{name}.json', 'w'))
