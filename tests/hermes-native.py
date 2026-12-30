"""Opt-in integration with an installed Hermes SDK and a temporary localhost fixture."""
import os, sys
sys.path.insert(0, os.environ['BEACON_HERMES_SRC'])
from pathlib import Path
home=Path(sys.argv[1]).resolve()
os.environ['HERMES_HOME']=str(home)
from hermes_cli.plugins import get_plugin_manager, discover_plugins
from hermes_cli.lifecycle import invoke_hook, has_hook
from hermes_cli.plugins_discovery import scan_directory
from tools.registry import registry
manifests=scan_directory(home/'plugins','user')
assert [m.name for m in manifests]==['beacon-execution']
discover_plugins()
pm=get_plugin_manager()
assert not pm.failed_loads()
assert has_hook('pre_api_request') and has_hook('post_api_request')

from toolsets import resolve_toolset
assert len(resolve_toolset('beacon'))==11
assert sorted(resolve_toolset('beacon'))==sorted(manifests[0].provides_tools)
from tools.schemas import get_tool_definitions
definitions=get_tool_definitions(enabled_toolsets=['beacon'],quiet_mode=True)
assert {tool['function']['name'] for tool in definitions if tool['function']['name'].startswith('beacon_task_')}==set(manifests[0].provides_tools)

import time, json, threading
from http.server import BaseHTTPRequestHandler,HTTPServer
received=[]
class Fixture(BaseHTTPRequestHandler):
    def do_POST(self):
        record=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        received.append(record['params'])
        assert self.headers['Authorization']=='Bearer '+'f'*64
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps({'jsonrpc':'2.0','id':1,'result':{'content':[{'type':'text','text':'{"fixture":true}'}]}}).encode())
    def log_message(self,*a):pass
server=HTTPServer(('127.0.0.1',0),Fixture)
threading.Thread(target=server.serve_forever,daemon=True).start()
cfg=json.loads((home/'plugins/beacon-execution/beacon.json').read_text(encoding='utf-8'))
assert Path(cfg['folder'])==home.parent.parent
(Path(cfg['folder'])/'manual-mcp.json').write_text(json.dumps({'token':'f'*64,'url':'http://127.0.0.1:%d/mcp'%server.server_port}),encoding='utf-8')
k={'session_id':'isolated','task_id':'fake','api_request_id':'ai-1'}
now=time.time()
invoke_hook('pre_api_request',**k,started_at=now-.5)
invoke_hook('post_api_request',**k,started_at=now-.5, ended_at=now,assistant_message={'tool_calls':[{'function':{'name':'beacon_task_ego'}}]*2})
for n in range(2):
    v=registry.dispatch('beacon_task_ego',{'op':'check','args':{}},session_id='isolated',task_id='fake')
    assert json.loads(v)['fixture']
assert len(received)==2
one,two=[r['context'] for r in received]
assert one['mutualOnly'] and Path(one['cwd'])==Path.cwd()
assert one['clock']['model']['end']-one['clock']['model']['start']==500
assert one['session']=='isolated' and one['agent']=='Hermes' and 'model' not in two['clock']
invoke_hook('pre_api_request',**k,started_at=now-.5)
invoke_hook('post_api_request',**k,started_at=now-.5,ended_at=now,assistant_message={'tool_calls':[{'function':{'name':'beacon_task_status'}}]})
def status(session):
    registry.dispatch('beacon_task_status',{},session_id=session,task_id='fake')
    return received[-1]['context']['clock']
assert 'model' not in status('other')
assert 'model' in status('isolated')
before=len(received)
registry.dispatch('beacon_task_status',{},session_id='',task_id='fake')
assert len(received)==before
server.shutdown()
