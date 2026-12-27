"""Current Expo web bundle, synthetic API only; no real credentials or writes."""
import argparse, functools, http.server, json, threading
from pathlib import Path
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright, expect

p=argparse.ArgumentParser();p.add_argument('--build',type=Path,required=True);p.add_argument('--output',type=Path,required=True);args=p.parse_args()
assert not args.output.exists();args.output.mkdir(parents=True)
class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if not (args.build/self.path.split('?')[0].lstrip('/')).is_file():self.path='/index.html'
        return super().do_GET()
    def log_message(self,*args):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=str(args.build)))
threading.Thread(target=server.serve_forever,daemon=True).start();base=f'http://127.0.0.1:{server.server_port}'
actor={'id':7,'name':'QA','email':'qa@example.invalid','role':'branch_manager','storeId':23,'allStores':False,'permissions':['contracts.read','contracts.finalize','vehicles.read','vehicles.receive']}
expiry=(datetime.now(timezone.utc)+timedelta(hours=8)).isoformat();now=datetime.now(timezone.utc).isoformat()
checks=[];errors=[];calls=[]
try:
 with sync_playwright() as pw:
  browser=pw.chromium.launch()
  for width,scheme in [(375,'light'),(430,'dark')]:
   context=browser.new_context(viewport={'width':width,'height':900},color_scheme=scheme,reduced_motion='reduce')
   state={'unread':1}
   def route(r):
    u=urlparse(r.request.url)
    if u.hostname=='127.0.0.1' and u.port==server.server_port:r.continue_();return
    if u.hostname not in ('mobile-api.example.invalid','himoto.vercel.app'):r.abort();return
    if r.request.method=='OPTIONS':
     r.fulfill(status=204,headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,POST,DELETE,OPTIONS'});return
    path=u.path.removeprefix('/api/mobile/v1');calls.append((path,r.request.method))
    def respond(data,status=200):r.fulfill(status=status,content_type='application/json',body=json.dumps(data),headers={'Access-Control-Allow-Origin':'*'})
    if path=='/session':respond({'token':'hm1_'+'a'*43,'expiresAt':expiry,'user':actor} if r.request.method=='POST' else {'expiresAt':expiry,'user':actor});return
    if path=='/workspace':respond({'user':actor,'stores':[{'id':23,'name':'QA Cơ sở'}]});return
    if path.startswith('/catalogue/'):respond({'rows':[],'total':0,'page':1,'pages':1,'statusCounts':[],'updatedAt':now});return
    if path=='/notifications/device':respond({'configured':False,'enabled':False});return
    if path=='/notifications':
     respond({'groups':[{'kind':'transfer','count':2}], 'unreadCount':state.get('unread',1),'pushCategories':['shift'],'observedAt':now});return
    if path=='/notifications/inbox/read':
     assert r.request.method=='POST' and r.request.post_data_json=={'all':True}
     state['unread']=0;respond({'unreadCount':0});return
    if path=='/notifications/inbox':
     assert parse_qs(u.query).get('category')==['shift']
     item={'id':10,'kind':'shift_reminder','category':'shift','title':'Nhắc vào ca','body':'QA ca 08h00','targetScreen':'attendance','targetParams':{},'priority':'normal','readAt':None if state.get('unread',1) else now,'createdAt':now}
     # An older API may still supply another category. Never render its text.
     stale={**item,'id':9,'title':'QA hợp đồng','kind':'approval','category':'contract','targetScreen':'contract'}
     respond({'items':[item,stale],'nextBefore':None,'unreadCount':state.get('unread',1),'observedAt':now});return
    respond({'message':'QA hồ sơ không tồn tại trong phạm vi','code':'NOT_FOUND'},404)
   context.route('**/*',route);page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
   page.set_default_timeout(15000);page.goto(base);expect(page.get_by_role('button',name='Đăng nhập',exact=True)).to_be_visible()
   assert page.get_by_text('Theo dõi đội xe',exact=False).count()==0
   logo=page.get_by_alt_text('Himoto',exact=True).first.bounding_box();assert abs(logo['x']+logo['width']/2-width/2)<4
   page.get_by_role('button',name='Đăng nhập',exact=True).click();expect(page.get_by_text('Nhập tài khoản và mật khẩu để tiếp tục.')).to_be_visible()
   page.screenshot(path=str(args.output/f'{width}-01-login.png'))
   page.get_by_role('textbox',name='Tài khoản',exact=True).fill('qa')
   page.get_by_label('Mật khẩu',exact=True).fill('synthetic-password')
   page.get_by_role('button',name='Đăng nhập',exact=True).click();page.wait_for_url(base+'/')
   page.get_by_role('button',name='Mở thông báo ca làm',exact=False).first.click(timeout=8000)
   expect(page.get_by_text('Nhắc vào ca',exact=True)).to_be_visible(timeout=8000)
   expect(page.get_by_text('Điều chuyển cần nhận',exact=False)).to_have_count(0)
   expect(page.get_by_text('QA hợp đồng',exact=True)).to_have_count(0)
   expect(page.get_by_text('Sự kiện gần đây',exact=True)).to_have_count(0)
   page.screenshot(path=str(args.output/f'{width}-02-notifications.png'),full_page=True)
   page.get_by_role('button',name='Đọc tất cả (1)',exact=True).click()
   expect(page.get_by_role('button',name='Đã đọc tất cả',exact=True)).to_be_disabled()
   page.get_by_role('button',name='Cài đặt đẩy',exact=True).click()
   page.screenshot(path=str(args.output/f'{width}-03-settings.png'),full_page=True)
   assert all('/notifications/groups' not in path and '/notifications/activity' not in path for path,_ in calls)
   assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
   checks.append({'width':width,'scheme':scheme,'shiftInbox':True,'markAll':True});context.close()
  browser.close()
 assert not errors,errors
 result={'ok':True,'flows':checks,'screenshots':6,'productionWrites':0,'externalPushMessages':0}
 (args.output/'results.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8');print(json.dumps(result,ensure_ascii=False))
except Exception:
 print('requests',calls[-10:],'errors',errors[:2])
 raise
finally:server.shutdown()
