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
            if msg['event']=='exit' and msg['id'] not in closed: raise AssertionError(msg)
            if check(msg):return msg
        raise AssertionError(out)
    def layout():return wait(lambda m:m['event']=='layout')
    def run(id,cmd,marker):
        out[id]=''
        send('input',id,text=base64.b64encode((cmd+'\r').encode()).decode())
        wait(lambda m:marker in out[id])
    out={}
    closed=set()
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
        send('save',keepOpen=True,settings={'default':'work','profiles':[{'id':'work'}]})
        assert layout()['tabs']['1']['profile']=='work'
        assert wait(lambda m:m['event']=='profilesApplied')['id']==1
        send('new',0,window=True)
        result=layout()
        assert result['tabs'][str(result['focus'])]['profile']=='work'
        other=result['focus']
        wid=first['windows'][0]['id']
        send('windowProfile',1,window=wid,text='paper')
        profiles=layout()['tabs']
        assert profiles['1']['profile']==profiles[str(child)]['profile']=='paper'
        assert profiles[str(other)]['profile']=='work'
        send('tabLink',child)
        assert layout()['focus']==child
        assert wait(lambda m:m['event']=='action')['action']=='link'
        send('linked',child,value=True,active=True,email='tab@example.com')
        assert layout()['tabs'][str(child)]['viewer']
        send('shareStart',1,window=wid,control=True)
        send('shareStart',1,window=wid,control=True,pinVerifier='bad')
        verifier='A'*22+'.'+'B'*42+'A'
        send('shareStart',1,window=wid,control=True,pinVerifier=verifier)
        request=wait(lambda m:m['event']=='shareHost')
        assert request['pinVerifier']==verifier
        host=request['id']
        start=layout()
        assert verifier not in json.dumps(start)
        assert start['windows'][0]['share']['protected']
        send('shareState',host,linked=True,active=True,selected=child,stream=1,email='viewer@example.com')
        assert layout()['windows'][0]['share']['selected']==child
        send('shareResize',host,tab=child,stream=0,cols=42,rows=20)
        # The same shell follows portrait, keyboard open, rotation and keyboard closed.
        for index,(cols,rows) in enumerate([(41,38),(41,16),(93,7),(93,17)]):
            send('shareResize',host,tab=child,stream=1,cols=cols,rows=rows,claim=index==0)
            resize=wait(lambda m:m['event']=='shareResize')
            assert (resize['id'],resize['stream'],resize['host'],resize['cols'],resize['rows'])==(child,1,host,cols,rows)
            assert resize['claim'] is (index==0)
            send('size',child,cols=resize['cols'],rows=resize['rows'])
            run(child,'stty size',f'{rows} {cols}')
        send('shareResize',host,tab=child,stream=1,reset=True)
        assert wait(lambda m:m['event']=='shareResize')['reset'] is True
        send('shareInput',host,tab=child,stream=1,text='export FROM_WINDOW=permitted\r')
        run(child,'echo "check-$FROM_WINDOW"','check-permitted')
        send('shareFrame',1,window=wid,host=host,stream=1,frame={'type':'wrong'})
        send('shareFrame',child,window=wid,host=host,stream=1,frame={'type':'screen'})
        assert wait(lambda m:m['event']=='shareFrame')['frame']['type']=='screen'
        send('new',child)
        added=layout()
        assert added['focus'] in added['windows'][0]['tabs']
        closed.add(1)
        send('close',1)
        assert layout()['windows'][0]['share']['host']==host
        send('place',child,target=0)
        moved=layout()
        assert child not in moved['windows'][0]['tabs']
        assert moved['tabs'][str(child)]['linked']
        send('shareInput',host,tab=child,stream=1,text='export FROM_WINDOW=invalid\r')
        send('shareFrame',child,window=wid,host=host,stream=1,frame={'type':'moved'})
        send('place',child,target=wid)
        assert wait(lambda m:m['event'] in ('shareFrame','layout'))['windows'][0]['share']['selected']==0
        send('shareState',host,linked=True,active=True,selected=child,stream=1)
        assert layout()['windows'][0]['share']['selected']==0
        send('shareInput',host,tab=child,stream=1,text='export FROM_WINDOW=stale\r')
        send('shareEnd',host)
        assert 'share' not in wait(lambda m:m['event'] in ('shareFrame','layout'))['windows'][0]
        run(child,'echo "after-$FROM_WINDOW"','after-permitted')
        print('PASS window profile scope, independent links, selected stream, moving and revoking access')
        again=subprocess.run([binary],input=b'',capture_output=True,env=env,check=True)
        assert json.loads(again.stdout)['tabs']['1']['profile']=='work'
        print('PASS names, preferences across launches, shell, resize, profile, directory, split, merge, default, process continuity')
    finally:
        p.stdin.close()
        p.wait(timeout=4)
