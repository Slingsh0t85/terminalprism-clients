"""End-to-end PTY and window tests, isolated from the user's shell config and profiles."""
import os, tempfile, subprocess, json, base64, time, selectors, pathlib
binary=os.environ.get('CORE','target/debug/prism-core')
with tempfile.TemporaryDirectory() as home:
    env=dict(os.environ, HOME=home, SHELL='/bin/sh', XDG_CONFIG_HOME=home, TMUX_TMPDIR=home)
    folder=pathlib.Path(home)/'directory with spaces'
    folder.mkdir()
    p=subprocess.Popen([binary],stdin=subprocess.PIPE,stdout=subprocess.PIPE,env=env,bufsize=0)
    sel=selectors.DefaultSelector()
    sel.register(p.stdout,selectors.EVENT_READ)
    def send(op,id=1,**kwargs):
        p.stdin.write((json.dumps(dict(op=op,id=id,**kwargs))+'\n').encode())
    def wait(check):
        until=time.monotonic()+5
        while time.monotonic()<until and sel.select(max(0,until-time.monotonic())):
            msg=json.loads(p.stdout.readline())
            if msg['event']=='data':
                send('ack',msg['id'])
                out[msg['id']]=out.get(msg['id'],'')+base64.b64decode(msg['data']).decode(errors='replace')
            if msg['event']=='exit': raise AssertionError(msg)
            if check(msg):return msg
        raise AssertionError(out)
    def layout():return wait(lambda m:m['event']=='layout')
    def run(id,cmd,marker):
        out[id]=''
        send('input',id,text=base64.b64encode((cmd+'\r').encode()).decode())
        wait(lambda m:marker in out[id])
    out={}
    try:
        first=layout()
        assert first['windows'][0]['tabs']==[1]
        send('ready',cols=90,rows=31)
        run(1,"cd 'directory with spaces' && stty size && export PRISM_TEST=alive",'31 90')
        send('windowName',text='Deploy')
        assert layout()['windows'][0]['name']=='Deploy'
        send('rename',text='Build')
        assert layout()['tabs']['1']['name']=='Build'
        send('title',text='foreground job')
        renamed=layout()
        assert renamed['tabs']['1']['name']=='Build' and renamed['windows'][0]['name']=='Deploy'
        send('profile',text='work')
        layout()
        send('new')
        w=layout()
        child=w['focus']
        assert w['tabs'][str(child)]['profile']=='work'
        assert w['windows'][0]['name']=='Deploy' and not w['tabs'][str(child)]['name']
        send('ready',child)
        run(child,'pwd',str(folder.resolve()))
        run(child,'export DETACHED_TEST=running && echo ready','ready')
        send('place',child,target=0)
        split=layout()
        assert len(split['windows'])==2 and split['focus']==child
        assert split['windows'][1]['tabs']==[child] and split['windows'][1]['active']==child
        send('size',child,rows=26,cols=70)
        send('size',1,rows=26,cols=71)
        run(child,'echo "$DETACHED_TEST" && stty size','26 70')
        assert 'running' in out[child]
        run(1,'stty size','26 71')
        send('place',child,target=first['windows'][0]['id'],index=0)
        assert layout()['windows'][0]['tabs']==[child,1]
        send('size',rows=41,cols=101)
        run(1,'echo "$PRISM_TEST" && stty size','41 101')
        assert 'alive' in out[1]
        send('save',settings={'default':'work','profiles':[{'id':'work'}]})
        assert layout()['tabs']['1']['profile']=='work'
        send('new',0,window=True)
        result=layout()
        assert result['tabs'][str(result['focus'])]['profile']=='work'
        again=subprocess.run([binary],input=b'',capture_output=True,env=env,check=True)
        assert json.loads(again.stdout)['tabs']['1']['profile']=='work'
        print('PASS names, preferences across launches, shell, resize, profile, directory, split, merge, default, process continuity')
    finally:
        p.stdin.close()
        p.wait(timeout=4)
