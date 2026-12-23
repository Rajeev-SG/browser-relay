import json,sys
rows=[json.loads(l) for l in open(sys.argv[1])]
for i in [int(x) for x in sys.argv[2:]]:
    r=rows[i]; print('==',r['arm'],r['task'],r['wallMs']/1000,'api',r['apiMs'])
    for e in r['events']:
        print(f"{e['at']/1000:7.1f} {'W' if e['worker'] else ' '} "+(f"CALL {e.get('call')} {e.get('input','')[:170]!r}" if 'call' in e else f"RES {e.get('chars')} {e.get('result','')[:110]!r}" if 'result' in e else f"TEXT {e.get('text','')[:150]!r}"))
