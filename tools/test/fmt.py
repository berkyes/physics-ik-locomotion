import sys, json
d = {}
for line in sys.stdin:
    if ' = ' in line:
        k, v = line.split(' = ', 1)
        try:
            d[k] = json.loads(v)
        except Exception:
            d[k] = v.strip()
if 'scenario' not in d:
    print('NO OUTPUT')
    sys.exit(0)
j = d.get('joints', {})
g = lambda k: d.get(k, '?')
print('%-7s hand %5.1fmm(>3:%d) foot %5.1fmm(>20:%d) stepDur>=%.2f steps %d  v %.2f/%.2f  pelvis dn/up %.2f/%.2f  boardVy %.2f  kneeSide %.1f(>8:%d) kneeIn %s  jerkFrames %d' % (
    d['scenario'], g('maxHandErrMm'), g('handOver3'), g('maxFootErrMm'), g('footOver20'), g('minStepDur'), g('steps'), g('maxFwdSpeed'), g('maxBackSpeed'),
    g('maxPelvisDrop'), g('maxPelvisRise'), g('maxBoardVy'), g('maxKneeSideCm'), g('kneeSideOver8'), g('kneeInStep'), g('jerkFrames')))
print('        max accel: ' + '  '.join('%s %d' % (k.replace('Left', 'L').replace('Right', 'R'), v[1]) for k, v in j.items()))
print('        rms accel: ' + '  '.join('%s %d' % (k.replace('Left', 'L').replace('Right', 'R'), v[0]) for k, v in j.items()))
print('        arm ext max %.3f mean %.3f (>0.95: %s)  minHeadD %.3f  maxFix %.3f  lean %.0f..%.0f' % (g('maxExt'), g('sumExt') / g('frames'), g('extOver95'), g('minHeadD'), g('maxFix'), g('minLean'), g('maxLean')))
print('        step time min %.2f mean %.2f max %.2f s over %s starts; a foot in the air %.0f%% of the time' % (g('minStepDur'), g('durSum') / max(1, g('durN')), g('maxStepDur'), g('durN'), 100 * g('airFrames') / g('frames')))
print('        events: ' + ' | '.join(d.get('events', [])))
