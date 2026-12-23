"""Local browser acceptance with synthetic images and fully intercepted requests."""
from pathlib import Path
from tempfile import TemporaryDirectory
import io
import re
import subprocess
from PIL import Image
from playwright.sync_api import sync_playwright

BUILD = r"""
const path=require('path'),fs=require('fs'),dest=process.argv[2];
const lib=require('next/dist/compiled/webpack/webpack');lib.init();
fs.writeFileSync(path.join(dest,'loader.cjs'),"const ts=require("+JSON.stringify(require.resolve('typescript'))+");module.exports=function(source){return ts.transpileModule(source,{fileName:this.resourcePath,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}}).outputText;};");
fs.writeFileSync(path.join(dest,'view.tsx'),"import {createRoot} from 'react-dom/client';import {SavedRecordPhotos} from '@/components/management/RecordPhotoFields';createRoot(document.querySelector('main')).render(<SavedRecordPhotos entity='contracts' recordId={91} compact slots={[{key:'rental-1',label:'Front'},{key:'rental-2',label:'Rear'}]}/>);");
const build=lib.webpack({entry:path.join(dest,'view.tsx'),output:{path:dest,filename:'app.js'},mode:'development',devtool:false,
resolve:{extensions:['.tsx','.ts','.js','.mjs'],alias:{'@':path.resolve('src')},modules:[path.resolve('node_modules'),'node_modules']},
module:{rules:[{test:/\.tsx?$/,exclude:/node_modules/,use:[path.join(dest,'loader.cjs')]}]}});
build.run((error,stats)=>build.close(()=>{if(error||stats.hasErrors()){console.error(error||stats.toString({all:false,errors:true}));process.exitCode=1;}}));
"""

def run(browser, app):
    context=browser.new_context()
    key='a'*64
    saved=[]
    requests=[]
    interrupted=False
    def serve(route):
        request=route.request
        path=request.url.split('127.0.0.1:8108')[-1]
        if path=='/':
            return route.fulfill(content_type='text/html',body='<meta charset="utf-8"><main></main><script src="/app.js"></script>')
        if path=='/app.js':
            return route.fulfill(content_type='application/javascript',body=app)
        if path=='/api/auth/photo-uploads/sign':
            return route.fulfill(json={'status':'success','data':{'provider':'cloudfly'}})
        if path=='/api/auth/photo-uploads/image':
            requests.append('upload')
            if interrupted:
                return route.abort()
            uid=request.headers['x-upload-id']
            return route.fulfill(json={'status':'success','data':{'public_id':'qa/'+uid,'version':1,'signature':'c'*64}})
        if path.startswith('/api/auth/record-photos/contracts/91'):
            if request.method=='PUT':
                assert request.post_data_json['public_id'].startswith('qa/')
                requests.append('save')
                saved.append({'slot':path.split('/')[-1],'updated_at':'2026-12-23T11:00:00Z'})
            return route.fulfill(json={'status':'success','data':saved,'draftKey':key})
        route.abort()
    context.route(re.compile(r'^https?://'),serve)
    def reopen():
        p=context.new_page()
        p.set_default_timeout(8000)
        p.goto('http://127.0.0.1:8108/')
        p.wait_for_selector('input[type=file][multiple]:not([disabled])',state='attached')
        return p
    buf=io.BytesIO()
    Image.new('RGB',(600,450),'teal').save(buf,'JPEG')
    photo={'name':'test.jpg','mimeType':'image/jpeg','buffer':buf.getvalue()}
    def add(p):
        p.locator('input[type=file][multiple]').first.set_input_files(photo)
        p.get_by_text('Đã giữ bản nháp ảnh',exact=False).first.wait_for()
    p=reopen()
    add(p)
    p.get_by_text('Kho ảnh đã nhận 1/1',exact=False).wait_for()
    assert requests==['upload']
    # No plaintext JPEG, receipt or account reference in browser storage.
    assert p.evaluate("""async()=>{const db=await new Promise(ok=>{const r=indexedDB.open('himoto-contract-photo-drafts');r.onsuccess=()=>ok(r.result)});
    const rows=await new Promise(ok=>{const r=db.transaction('files').objectStore('files').getAll();r.onsuccess=()=>ok(r.result)});db.close();
    return rows.length===1 && rows[0].data instanceof ArrayBuffer && !new TextDecoder().decode(rows[0].data).includes('rental-') && !JSON.stringify(rows).includes('qa/')}""")
    p.close()
    key='b'*64
    p=reopen()
    assert 'Đã khôi phục' not in p.locator('body').inner_text()
    p.close()
    key='a'*64
    p=reopen()
    p.get_by_text('Đã khôi phục 1 ảnh',exact=False).wait_for()
    p.get_by_text('Kho ảnh đã nhận 1/1',exact=False).wait_for()
    assert requests==['upload']
    p.get_by_role('button',name='Lưu ảnh',exact=True).first.click()
    p.get_by_text('Đã lưu ảnh.',exact=True).wait_for()
    assert requests==['upload','save']
    p.close()
    p=reopen()
    assert 'Đã khôi phục' not in p.locator('body').inner_text()
    interrupted=True
    add(p)
    p.get_by_role('button',name='Thử lại ảnh lỗi').wait_for()
    p.close()
    interrupted=False
    p=reopen()
    p.get_by_text('Đã khôi phục 1 ảnh',exact=False).wait_for()
    p.get_by_text('Kho ảnh đã nhận 1/1',exact=False).wait_for()
    p.close()
    assert requests==['upload','save','upload','upload']
    saved.append({'slot':'rental-2','updated_at':'2026-12-23T11:20:00Z'})
    p=reopen()
    assert 'Đã khôi phục' not in p.locator('body').inner_text()
    assert requests.count('save')==1
    saved.clear()
    p.close()
    p=reopen()
    interrupted=True
    add(p)
    p.get_by_role('button',name='Thử lại ảnh lỗi').wait_for()
    interrupted=False
    p.evaluate("window.dispatchEvent(new Event('online'))")
    p.get_by_text('Kho ảnh đã nhận 1/1',exact=False).wait_for()
    assert requests.count('upload')==5
    p.close()
    context.add_init_script("const old=Date.now;Date.now=()=>old()+25*60*60*1000")
    p=reopen()
    assert 'Đã khôi phục' not in p.locator('body').inner_text()
    assert requests.count('upload')==5
    context.close()
    print('PASS close/reopen, session isolation, receipt reuse, save, interrupted upload, concurrent edit, reconnect and expiry',flush=True)

with TemporaryDirectory() as tmp:
    subprocess.run(['node','-',tmp],input=BUILD,encoding='utf-8',check=True)
    script=(Path(tmp)/'app.js').read_bytes()
    with sync_playwright() as pw:
        for engine in (pw.chromium,pw.webkit):
            print(engine.name,flush=True)
            with engine.launch() as browser:
                run(browser,script)
