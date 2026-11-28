import sys, re, html, json
d = sys.stdin.read()
m = re.search(r'<pre id="%s"[^>]*>(.*?)</pre>' % sys.argv[1], d, re.S)
if not m:
    print('NO OUTPUT', len(d))
    sys.exit(0)
t = html.unescape(m.group(1))
try:
    j = json.loads(t)
    ser = j.pop('series', None)
    for k, v in j.items():
        print(k, '=', json.dumps(v))
    if ser:
        print('t target board boardY body pelvisY footL footR errmm sag duck D v bob range')
        for row in ser:
            print(row)
except Exception:
    print(t)
