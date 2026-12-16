//! End-to-end teaching workflow, driven only in an explicitly isolated app build.
use crate::storage_smoke_test::{evaluate,wait_for,TestResult};
use std::{fs,path::{Path,PathBuf},thread,time::{Duration,Instant}};
use tauri::{plugin::{Builder,TauriPlugin},Manager,Webview,WebviewUrl,WebviewWindow,WebviewWindowBuilder,Wry};
/// WKWebView reports English as the browser language; the reader checks expect German.
const READER_GERMAN: &str = "try{localStorage.setItem('livemitschrift-locale','de')}catch(_){}";

fn click(webview:&Webview<Wry>,selector:&str)->TestResult<()>{
    evaluate(webview,&format!("(() => {{const node=document.querySelector({});if(!node||node.disabled)throw Error('Missing enabled control');node.click();return true;}})()",serde_json::to_string(selector)?)).map_err(|error|format!("Click {selector} failed: {error}"))?;
    control_help(webview)
}
fn control_help(webview:&Webview<Wry>)->TestResult<()> {
    let missing=evaluate(webview,"[...document.querySelectorAll('button,input:not([type=file]),select,a[href],summary')].filter(n=>n.getClientRects().length&&!n.title.trim()).map(n=>n.id||n.getAttribute('aria-label')||n.tagName)")?;
    if missing.as_array().map_or(true,|items|!items.is_empty()) {return Err(format!("Controls without hover help: {missing}").into());}
    Ok(())
}
fn drag_action(webview:&Webview<Wry>,id:&str,target:&str,before:Option<&str>,cancel:bool)->TestResult<()> {
    evaluate(webview,&format!(r#"(() => {{
        const handle=document.querySelector('.customizer-row[data-id='+{id}+'] .customizer-grip');
        const zone=document.querySelector('.customizer-zone[data-target='+{target}+']');
        const before={before},row=before?zone.querySelector('[data-id='+before+']'):null;
        // A long list can push the drop zone out of the dialog's visible area.
        (row??zone).scrollIntoView({{block:'nearest'}});
        const source=handle.getBoundingClientRect(),dest=(row??zone).getBoundingClientRect();
        const x=dest.left+12,y=row?dest.top+2:dest.bottom-8;
        handle.dispatchEvent(new PointerEvent('pointerdown',{{pointerId:41,button:0,buttons:1,clientX:source.left+8,clientY:source.top+8,bubbles:true,cancelable:true}}));
        document.dispatchEvent(new PointerEvent('pointermove',{{pointerId:41,buttons:1,clientX:x,clientY:y,bubbles:true,cancelable:true}}));
        if(!document.querySelector('.customizer-drop'))throw Error('Missing insertion marker');
        document.dispatchEvent(new PointerEvent({end},{{pointerId:41,button:0,buttons:0,clientX:x,clientY:y,bubbles:true}}));
        return true;
    }})()"#,id=serde_json::to_string(id)?,target=serde_json::to_string(target)?,before=serde_json::to_string(&before)?,end=serde_json::to_string(if cancel{"pointercancel"}else{"pointerup"})?))?;
    Ok(())
}
fn action(webview:&Webview<Wry>,id:&str)->TestResult<()>{
    let primary=format!("#toolbar [data-action='{id}']");
    if evaluate(webview,&format!("!!document.querySelector({})",serde_json::to_string(&primary)?))?==true {
        click(webview,&primary)
    } else {
        if evaluate(webview,"document.getElementById('tools-panel').hidden")?==true {
            click(webview,"#toolbar [data-action=tools]")?;
        }
        let tool=format!("#tools-panel [data-action='{id}']");
        if evaluate(webview,&format!("!!document.querySelector({})",serde_json::to_string(&tool)?))?==true {
            return click(webview,&tool);
        }
        // Rarely used administration actions live in the settings dialog.
        if id=="settings" {return Err("Missing settings action".into());}
        action(webview,"settings")?;
        click(webview,&format!("#editor-dialog .settings-actions [data-action='{id}']"))
    }
}
/// Open the zoom menu (tools panel in the editor, bar in a reader) and click one of its controls.
fn zoom_menu(webview:&Webview<Wry>,selector:&str)->TestResult<()>{
    if evaluate(webview,"!document.querySelector('.zoom-menu')")?==true {action(webview,"zoom")?;}
    wait_for(webview,"!!document.querySelector('.zoom-menu')")?;
    click(webview,&format!(".zoom-menu {selector}"))
}
fn zoom_close(webview:&Webview<Wry>)->TestResult<()>{
    evaluate(webview,"document.querySelector('.zoom-menu')?.dispatchEvent(new Event('close'));true")?;
    wait_for(webview,"!document.querySelector('.zoom-menu')")
}
fn zoom_lock(webview:&Webview<Wry>)->TestResult<()>{zoom_menu(webview,"[data-zoom=lock]")?;zoom_close(webview)}
/// Step through the menu's presets until the given magnification.
fn zoom_to(webview:&Webview<Wry>,percent:u32)->TestResult<()>{
    zoom_menu(webview,"output")?;
    let reached=evaluate(webview,&format!("(() => {{const m=document.querySelector('.zoom-menu'),v=()=>parseInt(m.querySelector('output').textContent);for(let i=0;i<12&&v()!=={percent};i++)m.querySelector(v()<{percent}?'[data-zoom-step=\\'1\\']':'[data-zoom-step=\\'-1\\']').click();return v()==={percent};}})()"))?;
    if reached!=true {return Err(format!("Zoom menu did not reach {percent} %").into());}
    zoom_close(webview)
}
/// Choose a width from the width button's menu (index into the favorites).
fn width_choose(webview:&Webview<Wry>,index:usize)->TestResult<()>{
    action(webview,"width")?;wait_for(webview,"!!document.querySelector('.action-menu')")?;
    click(webview,&format!(".action-menu [data-value='{index}']"))?;
    wait_for(webview,"!document.querySelector('.action-menu')")
}
/// The width menu lists this favorite at the index; opened from the bar or from "…".
fn width_listed(webview:&Webview<Wry>,index:usize,label:&str)->TestResult<()>{
    if evaluate(webview,"!!document.querySelector('#toolbar .toolbar-actions [data-action=width]:not([hidden])')")?==true {action(webview,"width")?;}
    else {click(webview,"#toolbar .toolbar-more")?;click(webview,"body>.toolbar-menu [data-action=width]")?;}
    wait_for(webview,&format!("document.querySelector(\".action-menu [data-value='{index}'] span\")?.textContent==='{label}'"))?;
    evaluate(webview,"document.querySelector('.action-menu')?.dispatchEvent(new Event('close'));true")?;
    wait_for(webview,"!document.querySelector('.action-menu')")
}
fn saved(webview:&Webview<Wry>,count:usize)->TestResult<()>{wait_for(webview,&format!("document.getElementById('save-status')?.textContent==='Lokal gespeichert'&&document.getElementById('stroke-count')?.textContent==='{} {}'",count,if count==1{"Strich"}else{"Striche"}))}
fn page(webview:&Webview<Wry>,number:usize)->TestResult<()>{wait_for(webview,&format!("document.querySelector('.page-count')?.textContent==='{} / 2'",number))}
fn pdf(webview:&Webview<Wry>)->TestResult<()>{
    let window=webview.app_handle().get_webview_window(webview.label()).ok_or("Missing PDF test window")?;
    // WebKit suspends rendering when a window is occluded by another app too.
    // Keep only the window currently being verified above normal windows.
    window.set_always_on_top(true)?;window.show()?;window.set_focus()?;
    let result=(||{evaluate(webview,"window.__pdfTestFrame='waiting';requestAnimationFrame(()=>{window.__pdfTestFrame='fired';});true")?;wait_for(webview,"document.getElementById('pdf-background')?.dataset.assetReady==='true'")})();
    window.set_always_on_top(false)?;
    result
}
fn select_pdf(webview:&Webview<Wry>,bytes:&[u8],name:&str)->TestResult<()>{
    evaluate(webview,&format!("(() => {{const transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array({})],{},{{type:'application/pdf'}}));const field=document.getElementById('pdf-file');field.files=transfer.files;field.dispatchEvent(new Event('change',{{bubbles:true}}));return true;}})()",serde_json::to_string(bytes)?,serde_json::to_string(name)?))?;Ok(())
}
fn draw(webview:&Webview<Wry>,x:f64,y:f64)->TestResult<()>{
    wait_for(webview,&format!("(() => {{const p=document.getElementById('paper').getBoundingClientRect(),s=p.width/1200;return document.elementFromPoint(p.left+{x}*s,p.top+{y}*s)===document.getElementById('page');}})()"))?;
    evaluate(webview,&format!("(() => {{const p=document.getElementById('paper').getBoundingClientRect(),s=p.width/1200;const x=p.left+{x}*s,y=p.top+{y}*s;for(const [phase,dx,buttons]of [['down',0,1],['drag',15,1],['up',15,0]])window.dispatchEvent(new CustomEvent('livemitschrift-native-input',{{detail:{{phase,x:x+dx,y,pointerType:'mouse',pressure:0,buttons,button:0,eraser:false}}}}));return true;}})()"))?;Ok(())
}
/// The writing canvas covers only the visible area and follows scrolling one frame later; wait until it is under the point.
fn canvas_at(webview:&Webview<Wry>,x:f64,y:f64)->TestResult<()>{
    wait_for(webview,&format!("(() => {{const p=document.getElementById('paper').getBoundingClientRect(),s=p.width/1200;return document.elementFromPoint(p.left+{x}*s,p.top+{y}*s)===document.getElementById('page');}})()"))
}
fn pen(webview:&Webview<Wry>,phase:&str,x:f64,y:f64,buttons:u8)->TestResult<()>{
    evaluate(webview,&format!("(() => {{const p=document.getElementById('paper').getBoundingClientRect(),s=p.width/1200;window.dispatchEvent(new CustomEvent('livemitschrift-native-input',{{detail:{{phase:'{phase}',x:p.left+{x}*s,y:p.top+{y}*s,pointerType:'mouse',pressure:0,buttons:{buttons},button:0,eraser:false}}}}));return true;}})()"))?;Ok(())
}
/// Hold-to-straighten: a wavy stroke rests at (500, y), turns into a line preview, then its end follows the pen to (550, y).
fn straight_line(webview:&Webview<Wry>,y:f64)->TestResult<()>{
    canvas_at(webview,300.0,y)?;
    pen(webview,"down",300.0,y,1)?;
    for (x,dy) in [(350.0,40.0),(400.0,50.0),(450.0,40.0),(500.0,0.0)]{pen(webview,"drag",x,y+dy,1)?;}
    wait_for(webview,"document.querySelector('.selection-overlay line')?.closest('svg').style.display===''")?;
    pen(webview,"drag",550.0,y,1)?;pen(webview,"up",550.0,y,0)?;
    wait_for(webview,"document.querySelector('.selection-overlay line').closest('svg').style.display==='none'")
}
fn stroke_total(webview:&Webview<Wry>)->TestResult<usize>{
    Ok(evaluate(webview,"parseInt(document.getElementById('stroke-count').textContent)")?.as_u64().ok_or("Missing stroke count")? as usize)
}
/// Drag a shape with the pen; returns the preview path shown just before pen-up.
fn shape(webview:&Webview<Wry>,from:(f64,f64),to:(f64,f64))->TestResult<String>{
    canvas_at(webview,from.0,from.1)?;
    pen(webview,"down",from.0,from.1,1)?;
    pen(webview,"drag",(from.0+to.0)/2.0,(from.1+to.1)/2.0,1)?;
    pen(webview,"drag",to.0,to.1,1)?;
    wait_for(webview,"document.querySelector('.shape-preview').style.display===''")?;
    let path=evaluate(webview,"document.querySelector('.shape-preview path').getAttribute('d')")?;
    pen(webview,"up",to.0,to.1,0)?;
    wait_for(webview,"document.querySelector('.shape-preview').style.display==='none'")?;
    Ok(path.as_str().unwrap_or_default().to_string())
}
/// A generated PNG file of the given size, handed to the page like a user file.
const TEST_IMAGE:&str="(async (w,h) => {const c=document.createElement('canvas');c.width=w;c.height=h;const g=c.getContext('2d');g.fillStyle='#d04030';g.fillRect(0,0,w,h);const blob=await new Promise(r=>c.toBlob(r,'image/png'));const t=new DataTransfer();t.items.add(new File([blob],'test.png',{type:'image/png'}));return t;})";
/// Drag with the lasso from a point of the (first) image, given as fractions of its frame, by an offset in screen pixels.
fn drag_image(webview:&Webview<Wry>,fx:f64,fy:f64,dx:f64,dy:f64)->TestResult<()>{
    evaluate(webview,&format!("(() => {{const r=document.querySelector('.image-layer img').getBoundingClientRect(),x=r.left+r.width*{fx},y=r.top+r.height*{fy};for(const [phase,ox,oy,buttons] of [['down',0,0,1],['drag',{dx}/2,{dy}/2,1],['drag',{dx},{dy},1],['up',{dx},{dy},0]])window.dispatchEvent(new CustomEvent('livemitschrift-native-input',{{detail:{{phase,x:x+ox,y:y+oy,pointerType:'mouse',pressure:0,buttons,button:0,eraser:false}}}}));return true;}})()"))?;Ok(())
}
fn scroll(webview:&Webview<Wry>,y:f64)->TestResult<()>{
    evaluate(webview,&format!("(() => {{const p=document.getElementById('paper').getBoundingClientRect();document.getElementById('viewport').scrollTop={y}*p.width/1200;return true;}})()"))?;
    wait_for(webview,&format!("Math.abs(document.getElementById('viewport').scrollTop*1200/document.getElementById('paper').getBoundingClientRect().width-{y})<3"))
}
fn followed(instructor:&Webview<Wry>,reader:&Webview<Wry>)->TestResult<()>{
    let visible="(() => {const p=document.getElementById('paper').getBoundingClientRect(),v=document.getElementById('viewport').getBoundingClientRect();return Math.max(0,(v.top-p.top)*1200/p.width);})()";
    let y=evaluate(instructor,visible)?.as_f64().ok_or("Missing document viewport")?;
    wait_for(reader,&format!("Math.abs(({visible})-{y})<2&&document.getElementById('follow-return').hidden"))
}
fn painted(webview:&Webview<Wry>,x:f64,y:f64,expected:bool)->TestResult<()>{
    wait_for(webview,&format!("(() => {{const c=document.getElementById('page'),p=document.getElementById('paper').getBoundingClientRect(),r=c.getBoundingClientRect(),s=p.width/1200;const x=({x}*s+p.left-r.left)*c.width/r.width,y=({y}*s+p.top-r.top)*c.height/r.height;if(x<0||y<0||x>=c.width||y>=c.height)return false;return (c.getContext('2d').getImageData(Math.floor(x),Math.floor(y),1,1).data[3]>0)==={expected};}})()"))
}
fn reader(webview:&Webview<Wry>,label:&str,url:&str,width:f64)->TestResult<WebviewWindow<Wry>>{
    let reader=WebviewWindowBuilder::new(webview.app_handle(),label,WebviewUrl::External(url.parse()?)).initialization_script(READER_GERMAN).title("LiveMitschrift · Workflow-Browser").inner_size(width,800.0).build()?;
    // macOS suspends PDF animation frames when another test window fully covers this one.
    reader.show()?;reader.set_focus()?;
    wait_for(reader.as_ref(),"document.getElementById('connection')?.textContent?.startsWith('Live verbunden')")?;pdf(reader.as_ref())?;control_help(reader.as_ref())?;Ok(reader)
}
fn wait_file(path:&Path)->TestResult<()>{let deadline=Instant::now()+Duration::from_secs(20);while Instant::now()<deadline{if path.is_file(){return Ok(());}thread::sleep(Duration::from_millis(50));}Err(format!("Missing signal {}",path.display()).into())}
fn start_sharing(webview:&Webview<Wry>)->TestResult<String>{
    evaluate(webview,&format!("document.getElementById('share-key').value='dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd';document.getElementById('share-server').value={};if(document.getElementById('share-status').dataset.state==='off')document.getElementById('share-toggle').click();true",serde_json::to_string(&std::env::var("LIVEMITSCHRIFT_LIVE_SMOKE_SERVER")?)?))?;
    wait_for(webview,"document.getElementById('share-status')?.dataset.state==='live'")?;
    wait_for(webview,"document.querySelector('.connection-indicator')?.dataset.connection==='live'&&document.querySelector('.connection-indicator').title.includes('Live verbunden')")?;
    Ok(evaluate(webview,"document.getElementById('viewer-link').href")?.as_str().ok_or("Missing notebook URL")?.to_owned())
}

fn writing_toolbar(webview:&Webview<Wry>)->TestResult<()> {
    wait_for(webview,"document.querySelector('#toolbar .connection-word')?.textContent==='Lokal'&&document.querySelectorAll('#toolbar .toolbar-divider:not([hidden])').length>=2&&!!document.querySelector('#toolbar [data-action=width]')?.classList.contains('has-menu')")?;
    wait_for(webview,"document.getElementById('tools-panel').hidden&&!!document.querySelector('#toolbar [data-action=undo]')&&!document.querySelector('#toolbar [data-action=zoom]')&&!document.querySelector('#toolbar [data-action=import]')")?;
    control_help(webview)?;
    wait_for(webview,"document.querySelector('.connection-indicator')?.dataset.connection==='off'&&document.querySelector('.connection-indicator').title.includes('Nur lokal')")?;
    let top=evaluate(webview,"document.getElementById('paper').getBoundingClientRect().top")?.as_f64().ok_or("Missing paper")?;
    let bar_top=evaluate(webview,"document.getElementById('toolbar').getBoundingClientRect().top")?.as_f64().ok_or("Missing writing bar")?;
    action(webview,"tools")?;
    control_help(webview)?;
    wait_for(webview,&format!("!document.getElementById('tools-panel').hidden&&document.querySelector('#toolbar [data-action=tools]').getAttribute('aria-expanded')==='true'&&Math.abs(document.getElementById('paper').getBoundingClientRect().top-{top})<1"))?;
    wait_for(webview,"(() => {const p=document.getElementById('tools-panel'),b=document.getElementById('toolbar'),first=p.querySelector('button');return p.getBoundingClientRect().top===0&&first.getBoundingClientRect().top<20&&b.getBoundingClientRect().top>=p.getBoundingClientRect().bottom+8;})()")?;
    action(webview,"tools")?;
    wait_for(webview,&format!("document.getElementById('tools-panel').hidden&&Math.abs(document.getElementById('toolbar').getBoundingClientRect().top-{bar_top})<1"))?;
    // Moving the bar below the panel must not leave a reserved blank row above its tools.
    evaluate(webview,"(() => {for(let i=0;i<25;i++)document.querySelector('.toolbar-grip').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));return true;})()")?;
    let lower_top=evaluate(webview,"document.getElementById('toolbar').getBoundingClientRect().top")?.as_f64().ok_or("Missing moved writing bar")?;
    action(webview,"tools")?;
    wait_for(webview,&format!("Math.abs(document.getElementById('toolbar').getBoundingClientRect().top-{lower_top})<1&&document.querySelector('#tools-panel button').getBoundingClientRect().top<20"))?;
    action(webview,"tools")?;
    evaluate(webview,"document.querySelector('.toolbar-grip').dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}));true")?;
    click(webview,"#toolbar [aria-controls=drawer]")?;
    // The open drawer starts below the floating bar; topics are created at the end of the topic list.
    wait_for(webview,"(() => {const d=document.getElementById('drawer'),b=document.getElementById('toolbar');return !d.hidden&&d.getBoundingClientRect().top>=b.getBoundingClientRect().bottom&&!!document.querySelector('#drawer .drawer-create [data-action=blank]')&&!!document.querySelector('#drawer .drawer-create [data-action=import]')&&Math.abs(document.querySelector('#drawer .drawer-create').getBoundingClientRect().bottom-d.getBoundingClientRect().bottom)<2&&!document.querySelector('#toolbar .toolbar-context');})()")?;
    control_help(webview)?;
    action(webview,"tools")?;
    wait_for(webview,"!document.querySelector('#tools-panel [data-action=import]')&&!document.querySelector('#tools-panel [data-action=blank]')&&!document.querySelector('#tools-panel [data-action=image]')")?;
    wait_for(webview,&format!("(() => {{const d=document.getElementById('drawer'),p=document.getElementById('tools-panel');return !d.hidden&&!p.hidden&&d.getBoundingClientRect().top>=p.getBoundingClientRect().bottom&&document.querySelector('#toolbar [aria-controls=drawer]').getAttribute('aria-expanded')==='true'&&Math.abs(document.getElementById('paper').getBoundingClientRect().top-{top})<1;}})()"))?;
    click(webview,"#drawer [aria-label='Linke Leiste schließen']")?;
    wait_for(webview,"document.getElementById('drawer').hidden&&!document.getElementById('tools-panel').hidden")?;
    click(webview,"#toolbar [aria-controls=drawer]")?;
    wait_for(webview,"!document.getElementById('drawer').hidden&&!document.getElementById('tools-panel').hidden")?;
    action(webview,"tools")?;
    wait_for(webview,"!document.getElementById('drawer').hidden&&document.getElementById('tools-panel').hidden")?;
    click(webview,"#drawer [aria-label='Linke Leiste schließen']")?;
    wait_for(webview,"document.getElementById('drawer').hidden&&getComputedStyle(document.body).getPropertyValue('--drawer-bar-inset')==='0px'")?;
    action(webview,"pen-presets")?;
    control_help(webview)?;
    click(webview,"[aria-label='Farbe hinzufügen']")?;click(webview,"[aria-label='Strichdicke hinzufügen']")?;
    wait_for(webview,"document.querySelectorAll('[data-pen-color^=pen-]').length===5&&document.querySelectorAll('[data-pen-width^=pen-]').length===4")?;
    click(webview,"[aria-label='Farbe 5 entfernen']")?;click(webview,"[aria-label='Strichdicke 4 entfernen']")?;
    evaluate(webview,"(() => {const c=document.querySelector('[data-pen-color=\"pen-0\"]'),w=document.querySelector('[data-pen-width=\"pen-0\"]');c.value='#123456';c.dispatchEvent(new Event('input'));w.value='2';w.dispatchEvent(new Event('input'));return true;})()")?;
    click(webview,".pen-presets-form button[type=submit]")?;
    wait_for(webview,"!document.getElementById('editor-dialog').open&&document.querySelector('#toolbar [data-action=color-0]').style.getPropertyValue('--ink-color')==='#123456'")?;
    width_listed(webview,0,"Strichdicke 2")?;
    width_choose(webview,0)?;
    // The active pen button opens the choice between the round pen and the calligraphy nib.
    action(webview,"pen")?;click(webview,".action-menu [data-value=calligraphy]")?;
    wait_for(webview,"document.querySelector('#toolbar [data-action=pen]').getAttribute('aria-label')==='Kalligrafie-Feder'")?;
    action(webview,"pen")?;click(webview,".action-menu [data-value=round]")?;
    wait_for(webview,"!document.getElementById('editor-dialog').open&&document.querySelector('#toolbar [data-action=width]').getAttribute('aria-label')==='Strichdicke 2'")?;
    width_choose(webview,1)?;
    action(webview,"pen-presets")?;
    evaluate(webview,"(() => {const c=document.querySelector('[data-pen-color=\"pen-0\"]');c.value='#ffffff';c.dispatchEvent(new Event('input'));document.getElementById('editor-dialog').close();return true;})()")?;
    wait_for(webview,"document.querySelector('#toolbar [data-action=color-0]').style.getPropertyValue('--ink-color')==='#123456'")?;
    action(webview,"customize")?;
    control_help(webview)?;
    drag_action(webview,"color-0","toolbar",Some("undo"),false)?;
    wait_for(webview,"document.querySelector('#toolbar .toolbar-actions>button').dataset.action==='color-0'&&document.querySelector('.customizer-zone[data-target=toolbar] .customizer-row').dataset.id==='color-0'")?;
    drag_action(webview,"undo","menu",None,true)?;
    wait_for(webview,"!!document.querySelector('.customizer-zone[data-target=toolbar] [data-id=undo]')&&!document.querySelector('.customizer-drop')")?;
    drag_action(webview,"eraser","menu",None,false)?;
    wait_for(webview,"!!document.querySelector('.customizer-zone[data-target=menu] [data-id=eraser]')&&!document.querySelector('#toolbar .toolbar-actions [data-action=eraser]')")?;
    drag_action(webview,"eraser","toolbar",Some("width"),false)?;
    wait_for(webview,"!!document.querySelector('#toolbar .toolbar-actions [data-action=eraser]')")?;
    click(webview,".customizer [data-action=pen-presets]")?;
    wait_for(webview,"!document.querySelector('.customizer').open&&document.querySelector('.pen-presets-form')!==null")?;
    for _ in 0..3 {click(webview,"[aria-label='Farbe hinzufügen']")?;}
    for width in [4.2,8.4,12.35] {
        click(webview,"[aria-label='Strichdicke hinzufügen']")?;
        evaluate(webview,&format!("(() => {{const w=[...document.querySelectorAll('[data-pen-width^=pen-]')].at(-1);w.value='{width}';w.dispatchEvent(new Event('input'));return true;}})()"))?;
    }
    evaluate(webview,"(() => {const c=document.querySelector('[data-pen-color-hex=\"pen-6\"]');c.value='#118899';c.dispatchEvent(new Event('input'));return true;})()")?;
    click(webview,".pen-presets-form button[type=submit]")?;
    wait_for(webview,"!document.getElementById('editor-dialog').open&&document.querySelector('#toolbar [data-action=color-6]').style.getPropertyValue('--ink-color')==='#118899'")?;
    width_listed(webview,5,"Strichdicke 12,35")?;
    println!("TOOLBAR_PASS independent panels without overlap, compact top panel, floating bar avoidance/restoration without moving paper; direct presets, configurable favorites, cancel and pen selection");
    Ok(())
}
fn local(webview:&Webview<Wry>,directory:&Path)->TestResult<()>{
    saved(webview,1)?;
    writing_toolbar(webview)?;
    wait_for(webview,"document.getElementById('input-high-rate').checked")?;
    select_pdf(webview,&fs::read(std::env::var_os("LIVEMITSCHRIFT_WORKFLOW_PDF").ok_or("Missing PDF fixture")?)?,"Vorlesung.pdf")?;
    page(webview,1)?;pdf(webview)?;saved(webview,0)?;
    wait_for(webview,"(() => {const c=document.getElementById('pdf-background'),p=c.getContext('2d').getImageData(Math.floor(c.width/2),Math.floor(c.height/2),1,1).data;return Math.abs(p[0]-57)<5&&Math.abs(p[1]-117)<5&&Math.abs(p[2]-102)<5;})()")?;
    click(webview,".page-count")?;
    wait_for(webview,"document.querySelectorAll('.thumbnail canvas[data-preview-ready=true]').length===2")?;
    wait_for(webview,"(() => {const c=document.querySelector('.thumbnail canvas'),p=c.getContext('2d').getImageData(128,72,1,1).data;return Math.abs(p[0]-57)<5&&Math.abs(p[1]-117)<5&&Math.abs(p[2]-102)<5;})()")?;
    evaluate(webview,"document.getElementById('editor-dialog').close();true")?;
    draw(webview,600.0,337.5)?;saved(webview,1)?;painted(webview,600.0,337.5,true)?;
    evaluate(webview,"(() => {const r=document.getElementById('paper').getBoundingClientRect(),s=r.width/1200,x=r.left+600*s,y=r.top+337.5*s;for(const [pressure,buttons]of [[0,2],[.4,3],[0,2],[0,0]])window.dispatchEvent(new CustomEvent('livemitschrift-native-input',{detail:{phase:'move',pointerType:'pen',x,y,pressure,buttons,button:-1,eraser:false}}));return true;})()")?;
    saved(webview,0)?;wait_for(webview,"document.getElementById('paper').dataset.tool==='pen'")?;
    action(webview,"undo")?;saved(webview,1)?;painted(webview,600.0,337.5,true)?;
    action(webview,"redo")?;saved(webview,0)?;action(webview,"undo")?;saved(webview,1)?;
    click(webview,"#toolbar [aria-label='Nächste Seite']")?;page(webview,2)?;pdf(webview)?;saved(webview,0)?;
    action(webview,"color-1")?;draw(webview,300.0,350.0)?;saved(webview,1)?;
    click(webview,"#toolbar [aria-label='Vorherige Seite']")?;page(webview,1)?;saved(webview,1)?;
    for _ in 0..4{
        let height=evaluate(webview,"document.getElementById('paper').getBoundingClientRect().height")?.as_f64().ok_or("Missing paper height")?;
        evaluate(webview,"document.getElementById('viewport').scrollTop=document.getElementById('viewport').scrollHeight;true")?;
        wait_for(webview,&format!("document.getElementById('paper').getBoundingClientRect().height>{height}+100"))?;
    }
    scroll(webview,4800.0)?;action(webview,"color-1")?;draw(webview,400.0,5000.0)?;saved(webview,2)?;painted(webview,400.0,5000.0,true)?;
    wait_for(webview,"document.getElementById('page').height<=(document.getElementById('viewport').clientHeight+3)*devicePixelRatio&&document.getElementById('paper').getBoundingClientRect().height>document.getElementById('viewport').clientHeight*4")?;
    zoom_to(webview,125)?;
    painted(webview,400.0,5000.0,true)?;
    evaluate(webview,"(() => {const p=document.getElementById('paper').getBoundingClientRect(),v=document.getElementById('viewport').getBoundingClientRect(),x=(v.left+v.right)/2,y=(v.top+v.bottom)/2;window.__zoomAnchor={x:(x-p.left)*1200/p.width,y:(y-p.top)*1200/p.width};window.dispatchEvent(new CustomEvent('livemitschrift-native-zoom',{detail:{phase:'change',magnification:.2,x,y}}));return true;})()")?;
    wait_for(webview,"(() => {const p=document.getElementById('paper').getBoundingClientRect(),v=document.getElementById('viewport').getBoundingClientRect();return Math.abs(p.width-1800)<1&&Math.abs(((v.left+v.right)/2-p.left)*1200/p.width-window.__zoomAnchor.x)<1&&Math.abs(((v.top+v.bottom)/2-p.top)*1200/p.width-window.__zoomAnchor.y)<1;})()")?;
    zoom_lock(webview)?;
    evaluate(webview,"window.dispatchEvent(new CustomEvent('livemitschrift-native-zoom',{detail:{phase:'change',magnification:.5,x:500,y:400}}));requestAnimationFrame(()=>{window.__zoomLockDone=true;});true")?;
    wait_for(webview,"window.__zoomLockDone&&Math.abs(document.getElementById('paper').getBoundingClientRect().width-1800)<1")?;
    // A locked zoom ignores the shortcuts; unlocked, ⌘+/⌘−/⌘0/⌘9 change it.
    evaluate(webview,"document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'-',metaKey:true,bubbles:true,cancelable:true}));true")?;
    wait_for(webview,"Math.abs(document.getElementById('paper').getBoundingClientRect().width-1800)<1&&document.querySelector('#tools-panel [data-action=zoom]').getAttribute('aria-label').includes('fixiert')")?;
    zoom_lock(webview)?;
    evaluate(webview,"document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'-',metaKey:true,bubbles:true,cancelable:true}));true")?;
    wait_for(webview,"Math.abs(document.getElementById('paper').getBoundingClientRect().width-1500)<1")?;
    evaluate(webview,"document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'0',metaKey:true,bubbles:true,cancelable:true}));true")?;
    wait_for(webview,"document.querySelector('#tools-panel [data-action=zoom]').getAttribute('aria-label')==='Zoom: Fensterbreite'")?;
    zoom_menu(webview,"[data-zoom=page]")?;
    wait_for(webview,"!document.querySelector('.zoom-menu')&&/^Zoom: \\d+ %$/.test(document.querySelector('#tools-panel [data-action=zoom]').getAttribute('aria-label'))&&document.getElementById('viewport').scrollTop===0")?;
    zoom_to(webview,75)?;
    zoom_lock(webview)?;
    select_pdf(webview,b"not a valid PDF","broken.pdf")?;wait_for(webview,"!document.getElementById('error').hidden")?;saved(webview,2)?;page(webview,1)?;
    evaluate(webview,"document.getElementById('error').hidden=true;true")?;
    // Docking happens from the grip's bar menu, no longer from the settings dialog.
    wait_for(webview,"!document.querySelector('#editor-dialog .settings-actions [data-action=placement]')")?;
    click(webview,"#toolbar .toolbar-grip")?;wait_for(webview,"!document.querySelector('body>.toolbar-menu').hidden")?;
    evaluate(webview,"[...document.querySelectorAll('body>.toolbar-menu button')].find(b=>b.textContent==='Oben andocken').click();true")?;
    wait_for(webview,"!document.getElementById('toolbar').classList.contains('floating')&&!!document.querySelector('#toolbar .toolbar-grip')")?;
    action(webview,"tools")?;click(webview,"#toolbar [aria-controls=drawer]")?;
    wait_for(webview,"(() => {const d=document.getElementById('drawer'),p=document.getElementById('tools-panel');return !d.hidden&&!p.hidden&&d.getBoundingClientRect().top>=p.getBoundingClientRect().bottom;})()")?;
    click(webview,"#tools-panel [aria-label='Werkzeugleiste schließen']")?;
    wait_for(webview,"!document.getElementById('drawer').hidden&&document.getElementById('tools-panel').hidden")?;
    click(webview,"#drawer [aria-label='Linke Leiste schließen']")?;
    // Configure the real shared toolbar through its accessible move buttons.
    click(webview,".toolbar-more")?;click(webview,".toolbar-menu [aria-label='Leiste anpassen']")?;
    click(webview,".customizer .customizer-row[data-id=width] button[aria-label$='ins Menü']")?;
    evaluate(webview,"document.querySelector('.customizer').close();true")?;
    println!("WORKFLOW_PASS temporary lower-button erasing/restore, anchored pinch and locked zoom");
    println!("WORKFLOW_PASS seeded ink, two PDF pages, separate ink, eraser, undo/redo, long page, bounded canvas, zoom and invalid import");
    fs::write(directory.join("local-passed"),"ready")?;Ok(())
}
fn live(webview:&Webview<Wry>,directory:&Path)->TestResult<()>{
    saved(webview,2)?;page(webview,1)?;pdf(webview)?;
    wait_for(webview,"document.querySelector('#toolbar [data-action=color-0]').style.getPropertyValue('--ink-color')==='#123456'")?;
    wait_for(webview,"document.querySelector('#toolbar .toolbar-actions>button').dataset.action==='color-0'&&document.querySelector('#toolbar [data-action=color-6]').style.getPropertyValue('--ink-color')==='#118899'")?;
    wait_for(webview,"Math.abs(document.getElementById('paper').getBoundingClientRect().width-900)<1&&document.querySelector('#tools-panel [data-action=zoom]').getAttribute('aria-label').includes('fixiert')")?;
    wait_for(webview,"!document.getElementById('toolbar').classList.contains('floating')&&!document.querySelector('#toolbar .toolbar-actions [data-action=width]')&&!document.querySelector('#toolbar [data-action=zoom]')")?;
    width_listed(webview,0,"Strichdicke 2")?;width_listed(webview,5,"Strichdicke 12,35")?;
    scroll(webview,4800.0)?;painted(webview,400.0,5000.0,true)?;
    let url=start_sharing(webview)?;fs::write(directory.join("read-url"),&url)?;
    let first=reader(webview,"workflow-reader-a",&url,1000.0)?;
    wait_for(first.as_ref(),"document.getElementById('stroke-count')?.textContent==='2 Striche'&&!document.getElementById('toolbar').classList.contains('floating')")?;
    painted(first.as_ref(),400.0,5000.0,true)?;
    evaluate(first.as_ref(),"document.getElementById('viewport').dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-20,clientX:400,clientY:400,bubbles:true,cancelable:true}));true")?;
    wait_for(first.as_ref(),"!document.getElementById('follow-return').hidden&&document.getElementById('paper').getBoundingClientRect().width>1000")?;
    zoom_lock(first.as_ref())?;zoom_lock(first.as_ref())?;
    zoom_menu(first.as_ref(),"[data-zoom=fit]")?;wait_for(first.as_ref(),"!document.querySelector('.zoom-menu')")?;
    click(first.as_ref(),"#follow-return")?;
    // A shorter reader must follow scrolling, not chase ink below its viewport.
    evaluate(first.as_ref(),"(() => {const v=document.getElementById('viewport');v.style.flex='none';v.style.height='320px';return true;})()")?;
    followed(webview,first.as_ref())?;
    let before=evaluate(first.as_ref(),"document.getElementById('viewport').scrollTop")?.as_f64().ok_or("Missing reader scroll")?;
    draw(webview,600.0,5600.0)?;saved(webview,3)?;
    wait_for(first.as_ref(),"document.getElementById('stroke-count')?.textContent==='3 Striche'")?;
    thread::sleep(Duration::from_millis(250));
    wait_for(first.as_ref(),&format!("Math.abs(document.getElementById('viewport').scrollTop-{before})<1&&document.getElementById('follow-return').hidden"))?;
    scroll(webview,5200.0)?;followed(webview,first.as_ref())?;
    scroll(webview,4800.0)?;followed(webview,first.as_ref())?;
    evaluate(first.as_ref(),"(() => {const v=document.getElementById('viewport');v.style.flex='';v.style.height='';return true;})()")?;
    followed(webview,first.as_ref())?;
    println!("WORKFLOW_PASS shorter reader stays still during ink and follows instructor scroll in both directions");
    straight_line(webview,5300.0)?;saved(webview,4)?;
    wait_for(first.as_ref(),"document.getElementById('stroke-count')?.textContent==='4 Striche'")?;
    for view in [webview,first.as_ref()]{painted(view,525.0,5300.0,true)?;painted(view,400.0,5350.0,false)?;}
    action(webview,"undo")?;saved(webview,3)?;
    wait_for(first.as_ref(),"document.getElementById('stroke-count')?.textContent==='3 Striche'")?;painted(first.as_ref(),525.0,5300.0,false)?;
    println!("WORKFLOW_PASS hold-to-straighten replaces a wavy stroke by a movable straight line for instructor and reader; undo removes it");
    click(first.as_ref(),"#toolbar [aria-label='Nächste Seite']")?;page(first.as_ref(),2)?;
    wait_for(first.as_ref(),"!document.getElementById('follow-return').hidden&&document.getElementById('stroke-count').textContent==='1 Strich'")?;
    click(webview,"#toolbar [aria-label='Nächste Seite']")?;page(webview,2)?;
    click(webview,"#toolbar [aria-label='Vorherige Seite']")?;page(webview,1)?;page(first.as_ref(),2)?;
    click(first.as_ref(),"#follow-return")?;page(first.as_ref(),1)?;
    painted(first.as_ref(),400.0,5000.0,true)?;
    println!("WORKFLOW_PASS saved PDF restart, persistent toolbar preferences, HTTP reader, page/scroll follow and independent navigation");
    fs::write(directory.join("stop-server"),"ready")?;wait_file(&directory.join("server-stopped"))?;
    wait_for(webview,"document.getElementById('share-status').dataset.state==='reconnecting'")?;
    wait_for(webview,"document.querySelector('.connection-indicator')?.dataset.connection==='reconnecting'&&document.querySelector('.connection-indicator').title.includes('Verbindung unterbrochen')")?;
    action(webview,"eraser")?;draw(webview,400.0,5000.0)?;saved(webview,2)?;
    action(webview,"color-1")?;draw(webview,700.0,5400.0)?;saved(webview,3)?;
    fs::write(directory.join("offline-ink-ready"),"ready")?;wait_file(&directory.join("server-restarted"))?;
    wait_for(first.as_ref(),"document.getElementById('connection')?.textContent?.startsWith('Live verbunden')&&document.getElementById('stroke-count')?.textContent==='3 Striche'")?;
    painted(first.as_ref(),400.0,5000.0,false)?;painted(first.as_ref(),700.0,5400.0,true)?;
    let late=reader(webview,"workflow-reader-b",&url,780.0)?;
    painted(late.as_ref(),700.0,5400.0,true)?;
    evaluate(late.as_ref(),"document.getElementById('page').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'mouse',isPrimary:true,button:0,buttons:1,clientX:400,clientY:300}));true")?;
    wait_for(late.as_ref(),"document.getElementById('stroke-count').textContent==='3 Striche'")?;
    if evaluate(webview,"document.getElementById('viewer-link').href")?!=url{return Err("Read link changed after relay restart".into());}
    first.set_focus()?;
    let scroll_before=evaluate(first.as_ref(),"document.getElementById('viewport').scrollTop")?;
    // The viewer's CSP (connect-src 'self') forbids fetching blob: URLs, so keep the Blob it creates.
    evaluate(first.as_ref(),"(() => {const create=URL.createObjectURL;URL.createObjectURL=blob=>{window.__studentBlob=blob;return create.call(URL,blob);};return true;})()")?;
    action(first.as_ref(),"export")?;
    wait_for(first.as_ref(),"document.getElementById('export-dialog').open&&!document.getElementById('export-download').hidden")?;
    evaluate(first.as_ref(),"window.__studentPdf=null;void(async()=>{window.__studentPdf=Array.from(new Uint8Array(await window.__studentBlob.arrayBuffer()));})().catch(error=>{window.__studentPdf=String(error);});true")?;
    wait_for(first.as_ref(),"window.__studentPdf!==null")?;
    // A failed download leaves its error message instead of the bytes.
    if evaluate(first.as_ref(),"Array.isArray(window.__studentPdf)&&window.__studentPdf.length>100")?!=true {
        return Err(format!("Student PDF download failed: {}",evaluate(first.as_ref(),"String(window.__studentPdf).slice(0,300)")?).into());
    }
    let bytes:Vec<u8>=serde_json::from_value(evaluate(first.as_ref(),"window.__studentPdf")?)?;
    fs::write(directory.join("student-export.pdf"),bytes)?;
    click(first.as_ref(),"#export-close")?;
    if evaluate(first.as_ref(),"document.getElementById('viewport').scrollTop")?!=scroll_before {return Err("PDF export moved the reader viewport".into());}
    println!("BROWSER_EXPORT_PASS read-only HTTP viewer builds full multi-page vector PDF without changing navigation");
    println!("WORKFLOW_PASS actual relay restart, offline erasing/writing, PDF reupload, late reader and read-only input");
    fs::write(directory.join("live-passed"),"ready")?;Ok(())
}
fn locked_credentials(webview:&Webview<Wry>,directory:&Path)->TestResult<()> {
    saved(webview,3)?;
    wait_for(webview,"document.querySelector('.connection-indicator')?.dataset.connection==='error'&&document.querySelector('.connection-indicator').title.includes('Schlüssel benötigt')&&document.querySelector('.save-indicator').dataset.state==='ready'")?;
    click(webview,".connection-indicator")?;
    wait_for(webview,"document.getElementById('sharing-dialog').open&&document.getElementById('share-key').value===''")?;
    click(webview,"#share-load-key")?;
    wait_for(webview,"document.getElementById('share-key').value.length===64")?;
    click(webview,"#share-toggle")?;
    wait_for(webview,"document.querySelector('.connection-indicator').dataset.connection==='live'")?;
    println!("KEYCHAIN_PASS unavailable silent read leaves editor saved/offline; explicit key load reconnects without replacing local ink");
    fs::write(directory.join("keychain-passed"),"ready")?;Ok(())
}
fn reopen(webview:&Webview<Wry>,directory:&Path)->TestResult<()>{
    saved(webview,3)?;page(webview,1)?;pdf(webview)?;let url=start_sharing(webview)?;
    if url!=fs::read_to_string(directory.join("read-url"))?{return Err("Desktop restart changed the notebook link".into());}
    let reader=reader(webview,"workflow-reader-reopen",&url,900.0)?;
    wait_for(reader.as_ref(),"document.getElementById('stroke-count')?.textContent==='3 Striche'")?;
    println!("WORKFLOW_PASS desktop restart preserves committed edits and notebook read link");fs::write(directory.join("reopen-passed"),"ready")?;Ok(())
}
fn library(webview:&Webview<Wry>,directory:&Path)->TestResult<()> {
    local(webview,directory)?;
    // Export dialog: default name and range, remembered folder, all pages, then replace on a second export.
    action(webview,"export")?;
    wait_for(webview,"/^\\d{4}-\\d{2}-\\d{2}_.+_Meine Notizen$/.test(document.querySelector('#editor-dialog [name=export-name]')?.value)&&document.querySelector('#editor-dialog [name=export-range]').value==='1'&&document.querySelector('#editor-dialog [value=range]').checked")?;
    evaluate(webview,"(() => {const f=document.querySelector('.export-form');f.querySelector('[name=export-name]').value='export';f.querySelector('[name=export-range]').value='9';f.requestSubmit();return true;})()")?;
    wait_for(webview,"document.querySelector('.export-message').textContent.startsWith('Ungültiger Bereich')")?;
    evaluate(webview,"(() => {const f=document.querySelector('.export-form');f.querySelector('[value=all]').checked=true;f.requestSubmit();return true;})()")?;
    wait_file(&directory.join("export.pdf"))?;
    wait_for(webview,"document.querySelector('.export-message').textContent==='Gespeichert: export.pdf'")?;
    evaluate(webview,"document.getElementById('editor-dialog').close();true")?;
    wait_for(webview,"!document.querySelector('#toolbar [aria-controls=drawer]').disabled")?;
    action(webview,"export")?;
    wait_for(webview,&format!("document.querySelector('.export-folder span').textContent==={}&&document.querySelector('.export-form p').textContent.includes('zuletzt exportiert bis Seite')",serde_json::to_string(&directory.to_string_lossy())?))?;
    evaluate(webview,"(() => {const f=document.querySelector('.export-form');f.querySelector('[name=export-name]').value='export.pdf';f.requestSubmit();return true;})()")?;
    wait_for(webview,"document.querySelector('body>dialog[open] .danger')?.textContent==='Ersetzen'")?;
    click(webview,"body>dialog[open] .danger")?;
    wait_for(webview,"document.querySelector('.export-message').textContent==='Gespeichert: export.pdf'")?;
    evaluate(webview,"document.getElementById('editor-dialog').close();true")?;
    wait_for(webview,"!document.querySelector('#toolbar [aria-controls=drawer]').disabled")?;
    // Grid: a 5 mm notebook default scales with the paper; the page can switch it off and inherit again.
    action(webview,"grid")?;
    wait_for(webview,"document.querySelectorAll('#editor-dialog .grid-fields').length===3&&document.querySelector('.page-grid').hidden")?;
    let choose=|scope:usize,value:&str|evaluate(webview,&format!("(() => {{const s=document.querySelectorAll('#editor-dialog .grid-fields')[{scope}].querySelector('select');s.value='{value}';s.dispatchEvent(new Event('change'));return true;}})()"));
    choose(0,"squares")?;
    // The grid period must be 5 mm in container units and those units must resolve against the paper width.
    // WebKit may serialize calc(100cqw * f) as calc(Ncqw ...), so accept both forms.
    wait_for(webview,"(() => {const g=document.querySelector('.page-grid'),paper=document.getElementById('paper'),image=g.style.backgroundImage,long=/100cqw \\* ([\\d.]+)/.exec(image),short=/([\\d.]+)cqw/.exec(image);const units=long?100*Number(long[1]):short?Number(short[1]):NaN;const probe=document.createElement('div');probe.style.cssText=`position:absolute;width:${units}cqw`;paper.append(probe);const cell=probe.getBoundingClientRect().width;probe.remove();return !g.hidden&&image.startsWith('repeating-linear-gradient')&&Math.abs(units-100*5/210)<1e-3&&Math.abs(cell-paper.clientWidth*5/210)<0.5;})()")?;
    choose(2,"none")?;
    wait_for(webview,"document.querySelector('.page-grid').hidden")?;
    choose(2,"inherit")?;
    wait_for(webview,"!document.querySelector('.page-grid').hidden")?;
    choose(0,"none")?;
    wait_for(webview,"document.querySelector('.page-grid').hidden")?;
    evaluate(webview,"document.getElementById('editor-dialog').close();true")?;
    // Shapes: a rectangle, a circle from the shape menu and a snapped quadrant; each undoes as one step.
    scroll(webview,0.0)?;
    let before=stroke_total(webview)?;
    action(webview,"shape")?;
    wait_for(webview,"document.querySelector('#toolbar [data-action=shape]').getAttribute('aria-pressed')==='true'")?;
    shape(webview,(300.0,300.0),(500.0,420.0))?;saved(webview,before+1)?;
    wait_for(webview,"document.querySelector('#toolbar [data-action=shape]')?.classList.contains('has-menu')")?;
    action(webview,"shape")?;click(webview,".action-menu [data-value=circle]")?;
    shape(webview,(700.0,400.0),(760.0,400.0))?;saved(webview,before+2)?;
    action(webview,"snap")?;
    action(webview,"shape")?;click(webview,".action-menu [data-value=quadrant]")?;
    let path=shape(webview,(310.0,620.0),(520.0,480.0))?;saved(webview,before+4)?;
    // Without a page grid, snapping uses 5 mm (1200 units = 210 mm): the origin lies on that grid.
    if evaluate(webview,&format!("(() => {{const s=5*1200/210;return {}.startsWith(`M${{Math.round(310/s)*s}} ${{Math.round(620/s)*s}}L`);}})()",serde_json::to_string(&path)?))?!=true {
        return Err(format!("Quadrant origin not snapped: {path}").into());
    }
    for count in [before+2,before+1,before] {action(webview,"undo")?;saved(webview,count)?;}
    action(webview,"snap")?;action(webview,"pen")?;
    click(webview,"[aria-label='Notizbücher und Themen']")?;
    click(webview,"#drawer [aria-label='Notizbücher und Themen verwalten']")?;
    click(webview,"[aria-label='Meine Notizen umbenennen']")?;
    evaluate(webview,"document.querySelector('#editor-dialog input').value='Backup lecture';document.querySelector('#editor-dialog form').requestSubmit();true")?;
    wait_for(webview,"document.querySelector('.management-row>span')?.textContent==='Backup lecture'")?;
    evaluate(webview,"document.getElementById('editor-dialog').close();true")?;
    wait_for(webview,"!document.querySelector('#toolbar [aria-controls=drawer]').disabled")?;
    action(webview,"backup")?;wait_file(&directory.join("export.livemitschrift"))?;
    wait_for(webview,"!document.querySelector('#toolbar [aria-controls=drawer]').disabled")?;
    evaluate(webview,&format!("(() => {{const transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array({})],'backup.livemitschrift'));const field=document.getElementById('backup-file');field.files=transfer.files;field.dispatchEvent(new Event('change',{{bubbles:true}}));return true;}})()",serde_json::to_string(&fs::read(directory.join("export.livemitschrift"))?)?))?;
    wait_for(webview,"document.querySelectorAll('#drawer select option').length===2")?;
    saved(webview,1)?;
    // Restore closes the tool panel; open the drawer through its visible toggle.
    wait_for(webview,"!document.querySelector('#toolbar [aria-controls=drawer]').disabled")?;
    click(webview,"#toolbar [aria-controls=drawer]")?;
    // Navigate to the copied PDF topic; its background must resolve locally.
    click(webview,"#drawer .topic-button:last-of-type")?;saved(webview,2)?;pdf(webview)?;
    // A topic reopens on its last viewed page, not on page 1.
    click(webview,"#toolbar [aria-label='Nächste Seite']")?;page(webview,2)?;
    click(webview,"#toolbar [aria-controls=drawer]")?;wait_for(webview,"!document.getElementById('drawer').hidden&&document.querySelectorAll('#drawer .topic-button').length===2")?;
    click(webview,"#drawer .topic-button")?;
    wait_for(webview,"document.querySelector('.page-count')?.textContent==='1 / 1'")?;
    click(webview,"#toolbar [aria-controls=drawer]")?;wait_for(webview,"!document.getElementById('drawer').hidden")?;
    click(webview,"#drawer .topic-button:last-of-type")?;page(webview,2)?;
    click(webview,"#toolbar [aria-label='Vorherige Seite']")?;page(webview,1)?;saved(webview,2)?;pdf(webview)?;
    let url=start_sharing(webview)?;fs::write(directory.join("read-url"),&url)?;
    wait_for(webview,"document.getElementById('share-status').textContent==='Live · Serverstand bestätigt'")?;
    let reader=reader(webview,"library-reader",&url,900.0)?;
    wait_for(reader.as_ref(),"document.getElementById('stroke-count')?.textContent==='2 Striche'")?;
    // Images: insert from a file, move and resize with the lasso, undo, delete; then paste and drop.
    scroll(webview,0.0)?;
    let size=|webview:&Webview<Wry>|->TestResult<(f64,f64)>{let v=evaluate(webview,"(() => {const r=document.querySelector('.image-layer img').getBoundingClientRect();return [r.left,r.width];})()")?;Ok((v[0].as_f64().unwrap_or(-1.0),v[1].as_f64().unwrap_or(-1.0)))};
    // Hover at a known spot first: inserted images are centred on the last pointer position over the page.
    evaluate(webview,"(() => {const v=document.getElementById('viewport').getBoundingClientRect();window.dispatchEvent(new CustomEvent('livemitschrift-native-input',{detail:{phase:'move',x:v.left+400,y:v.top+300,pointerType:'mouse',pressure:0,buttons:0,button:-1,eraser:false}}));return true;})()")?;
    evaluate(webview,&format!("(() => {{{TEST_IMAGE}(400,300).then(t=>{{const f=document.getElementById('image-file');f.files=t.files;f.dispatchEvent(new Event('change',{{bubbles:true}}));return true;}});return true;}})()"))?;
    wait_for(webview,"(() => {const i=document.querySelectorAll('.image-layer img');return i.length===1&&i[0].complete&&i[0].naturalWidth===400&&!document.querySelector('.image-selection').hidden&&document.querySelector('#toolbar [data-action=lasso]').getAttribute('aria-pressed')==='true';})()")?;
    wait_for(webview,"(() => {const r=document.querySelector('.image-layer img').getBoundingClientRect(),v=document.getElementById('viewport').getBoundingClientRect();return Math.abs(r.left+r.width/2-v.left-400)<3&&Math.abs(r.top+r.height/2-v.top-300)<3;})()")?;
    let (left,width)=size(webview)?;
    drag_image(webview,0.5,0.5,-60.0,40.0)?;
    wait_for(webview,&format!("Math.abs(document.querySelector('.image-layer img').getBoundingClientRect().left-{left}+60)<2"))?;
    drag_image(webview,1.0,1.0,80.0,0.0)?;
    wait_for(webview,&format!("document.querySelector('.image-layer img').getBoundingClientRect().width>{width}+40"))?;
    action(webview,"undo")?;
    wait_for(webview,&format!("Math.abs(document.querySelector('.image-layer img').getBoundingClientRect().width-{width})<2"))?;
    // Undo clears the selection; a lasso tap on the image selects it again.
    drag_image(webview,0.5,0.5,0.0,0.0)?;
    wait_for(webview,"!document.querySelector('.image-selection').hidden")?;
    // A selected image shows the selection bar; its "Löschen" deletes the image and hides the bar.
    wait_for(webview,"!document.querySelector('.selection-bar').hidden&&[...document.querySelectorAll('.selection-bar button')].map(b=>b.textContent).join()==='Kopieren,Ausschneiden,Löschen'")?;
    evaluate(webview,"[...document.querySelectorAll('.selection-bar button')].find(b=>b.textContent==='Löschen').click();true")?;
    wait_for(webview,"document.querySelectorAll('.image-layer img').length===0&&document.querySelector('.image-selection').hidden&&document.querySelector('.selection-bar').hidden")?;
    evaluate(webview,"(() => {const v=document.getElementById('viewport').getBoundingClientRect();window.dispatchEvent(new CustomEvent('livemitschrift-native-input',{detail:{phase:'move',x:v.left+300,y:v.top+250,pointerType:'mouse',pressure:0,buttons:0,button:-1,eraser:false}}));return true;})()")?;
    evaluate(webview,&format!("(() => {{{TEST_IMAGE}(200,100).then(t=>{{document.dispatchEvent(new ClipboardEvent('paste',{{clipboardData:t,bubbles:true}}));return true;}});return true;}})()"))?;
    wait_for(webview,"(() => {const i=document.querySelector('.image-layer img');return !!i&&i.complete&&i.naturalWidth===200;})()")?;
    // The pasted image is centred under the last (hovering) pointer position.
    wait_for(webview,"(() => {const r=document.querySelector('.image-layer img').getBoundingClientRect(),v=document.getElementById('viewport').getBoundingClientRect();return Math.abs(r.left+r.width/2-v.left-300)<3&&Math.abs(r.top+r.height/2-v.top-250)<3;})()")?;
    evaluate(webview,&format!("(() => {{{TEST_IMAGE}(120,120).then(t=>{{const v=document.getElementById('viewport').getBoundingClientRect();document.getElementById('viewport').dispatchEvent(new DragEvent('drop',{{dataTransfer:t,bubbles:true,cancelable:true,clientX:v.left+200,clientY:v.top+200}}));return true;}});return true;}})()"))?;
    wait_for(webview,"document.querySelectorAll('.image-layer img').length===2&&[...document.querySelectorAll('.image-layer img')].every(i=>i.complete&&i.naturalWidth>0)")?;
    // ⌘C on the dropped image, hover elsewhere, ⌘V: the copy is centred under the pointer.
    evaluate(webview,"(() => {const v=document.getElementById('viewport').getBoundingClientRect(),send=(phase,x,y,buttons)=>window.dispatchEvent(new CustomEvent('livemitschrift-native-input',{detail:{phase,x:v.left+x,y:v.top+y,pointerType:'mouse',pressure:0,buttons,button:phase==='move'?-1:0,eraser:false}}));send('down',200,200,1);send('up',200,200,0);return true;})()")?;
    wait_for(webview,"!document.querySelector('.image-selection').hidden")?;
    evaluate(webview,"(() => {const v=document.getElementById('viewport').getBoundingClientRect();document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'c',metaKey:true,bubbles:true}));window.dispatchEvent(new CustomEvent('livemitschrift-native-input',{detail:{phase:'move',x:v.left+520,y:v.top+320,pointerType:'mouse',pressure:0,buttons:0,button:-1,eraser:false}}));document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'v',metaKey:true,bubbles:true}));return true;})()")?;
    wait_for(webview,"(() => {const i=document.querySelectorAll('.image-layer img'),v=document.getElementById('viewport').getBoundingClientRect();return i.length===3&&[...i].some(e=>{const r=e.getBoundingClientRect();return Math.abs(r.left+r.width/2-v.left-520)<3&&Math.abs(r.top+r.height/2-v.top-320)<3;});})()")?;
    // The live reader receives the images once their files are uploaded and the edits committed.
    wait_for(webview,"document.getElementById('share-status').textContent==='Live · Serverstand bestätigt'")?;
    wait_for(reader.as_ref(),"(() => {const i=[...document.querySelectorAll('.image-layer img')];return i.length===3&&i.every(e=>e.complete&&e.naturalWidth>0&&!e.classList.contains('image-loading'));})()")?;
    println!("IMAGES_PASS file insert, lasso move and corner resize, undo, delete, clipboard paste and Finder-style drop, copy and paste under the pointer, live reader shows uploaded images");
    // Text boxes. WebKit must set the bundled fonts with exactly the advance widths of the metrics table
    // (reference values computed from packages/core/src/text-metrics.ts), or line breaks would differ.
    wait_for(webview,"document.fonts.check('100px \"LiveMitschrift Sans\"')&&document.fonts.check('100px \"LiveMitschrift Mono\"')||(document.fonts.load('100px \"LiveMitschrift Sans\"'),document.fonts.load('100px \"LiveMitschrift Mono\"'),false)")?;
    let widths=evaluate(webview,"(() => {const measure=(text,family)=>{const box=document.createElement('div');box.className='text-box';box.style.cssText=`position:absolute;font-size:100px;font-family:${family}`;const line=document.createElement('span');line.className='text-line';line.textContent=text;box.append(line);document.getElementById('paper').append(box);const width=line.getBoundingClientRect().width;box.remove();return width;};return [measure('Vorlesung Ä∑→','\"LiveMitschrift Sans\"'),measure('MMMMMMMMMM','\"LiveMitschrift Mono\"')];})()")?;
    if (widths[0].as_f64().unwrap_or(0.0)-712.1).abs()>0.5 || (widths[1].as_f64().unwrap_or(0.0)-600.0).abs()>0.5 {
        return Err(format!("Text box font widths differ from the metrics table: {widths}").into());
    }
    action(webview,"text")?;
    let tap=|x:f64,y:f64|evaluate(webview,&format!("(() => {{const v=document.getElementById('viewport').getBoundingClientRect(),send=(phase,buttons)=>window.dispatchEvent(new CustomEvent('livemitschrift-native-input',{{detail:{{phase,x:v.left+{x},y:v.top+{y},pointerType:'mouse',pressure:0,buttons,button:0,eraser:false}}}}));send('down',1);send('up',0);return true;}})()"));
    tap(200.0,520.0)?;
    wait_for(webview,"document.activeElement===document.querySelector('.text-editor textarea')")?;
    // "Fertig" is the primary action; an empty box starts one line tall; the bar never leaves the view.
    wait_for(webview,"(() => {const f=document.querySelector('.text-editor textarea'),d=document.querySelector('.text-options button.primary'),bar=document.querySelector('.text-options').getBoundingClientRect(),v=document.getElementById('viewport').getBoundingClientRect();return d?.textContent==='Fertig'&&f.getBoundingClientRect().height<parseFloat(getComputedStyle(f).lineHeight)*1.5&&bar.top>=v.top;})()")?;
    control_help(webview)?;
    evaluate(webview,"(() => {const f=document.querySelector('.text-editor textarea');f.value='Skript zur Vorlesung mit einem längeren Satz, der umbrechen muss: https://example.org/vorlesung/skript';f.dispatchEvent(new Event('input'));return true;})()")?;
    click(webview,".text-options button:last-child")?;
    wait_for(webview,"(() => {const b=document.querySelector('.text-layer .text-box');if(!b||document.querySelector('.text-editor'))return false;const lines=[...b.querySelectorAll('.text-line')],width=b.getBoundingClientRect().width;return lines.length>=2&&lines.every(l=>{const r=document.createRange();r.selectNodeContents(l);return r.getBoundingClientRect().width<=width+1||!l.textContent.trim().includes(' ');})&&lines.map(l=>l.textContent).join(' ').split(' ').every(w=>w.length>0)&&[...b.querySelectorAll('a')].every(a=>a.href==='https://example.org/vorlesung/skript');})()")?;
    // The live reader shows the same lines and a clickable link.
    wait_for(reader.as_ref(),"(() => {const b=document.querySelector('.text-layer .text-box');return !!b&&b.querySelectorAll('.text-line').length>=2&&!!b.querySelector('a[href=\"https://example.org/vorlesung/skript\"]');})()")?;
    let lines=evaluate(webview,"[...document.querySelector('.text-layer .text-box').querySelectorAll('.text-line')].map(l=>l.textContent)")?;
    let reader_lines=evaluate(reader.as_ref(),"[...document.querySelector('.text-layer .text-box').querySelectorAll('.text-line')].map(l=>l.textContent)")?;
    if lines!=reader_lines {return Err(format!("Reader lines {reader_lines} differ from editor lines {lines}").into());}
    // Lasso: a tap selects, the right handle narrows the box (more lines), a double tap edits, Esc ends editing.
    action(webview,"lasso")?;
    let count=|webview:&Webview<Wry>|->TestResult<u64>{Ok(evaluate(webview,"document.querySelector('.text-layer .text-box').querySelectorAll('.text-line').length")?.as_u64().unwrap_or(0))};
    let before=count(webview)?;
    evaluate(webview,"(() => {const r=document.querySelector('.text-layer .text-box').getBoundingClientRect(),send=(phase,x,buttons)=>window.dispatchEvent(new CustomEvent('livemitschrift-native-input',{detail:{phase,x,y:r.top+r.height/2,pointerType:'mouse',pressure:0,buttons,button:0,eraser:false}}));send('down',r.left+20,1);send('up',r.left+20,0);return true;})()")?;
    wait_for(webview,"!document.querySelector('.text-selection').hidden")?;
    evaluate(webview,"(() => {const r=document.querySelector('.text-layer .text-box').getBoundingClientRect(),send=(phase,x,buttons)=>window.dispatchEvent(new CustomEvent('livemitschrift-native-input',{detail:{phase,x,y:r.top+r.height/2,pointerType:'mouse',pressure:0,buttons,button:0,eraser:false}}));send('down',r.right,1);send('drag',r.right-r.width/4,1);send('drag',r.right-r.width/2,1);send('up',r.right-r.width/2,0);return true;})()")?;
    wait_for(webview,&format!("document.querySelector('.text-layer .text-box').querySelectorAll('.text-line').length>{before}"))?;
    evaluate(webview,"(() => {const r=document.querySelector('.text-layer .text-box').getBoundingClientRect(),send=(phase,buttons)=>window.dispatchEvent(new CustomEvent('livemitschrift-native-input',{detail:{phase,x:r.left+20,y:r.top+10,pointerType:'mouse',pressure:0,buttons,button:0,eraser:false}}));for(let i=0;i<2;i++){send('down',1);send('up',0);}return true;})()")?;
    wait_for(webview,"document.querySelector('.text-editor textarea')?.value.startsWith('Skript zur Vorlesung')")?;
    evaluate(webview,"document.querySelector('.text-editor textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true")?;
    wait_for(webview,"!document.querySelector('.text-editor')&&document.querySelectorAll('.text-layer .text-box').length===1")?;
    // The selection bar offers editing; Esc ends it again.
    evaluate(webview,"(() => {const r=document.querySelector('.text-layer .text-box').getBoundingClientRect(),send=(phase,buttons)=>window.dispatchEvent(new CustomEvent('livemitschrift-native-input',{detail:{phase,x:r.left+20,y:r.top+10,pointerType:'mouse',pressure:0,buttons,button:0,eraser:false}}));send('down',1);send('up',0);return true;})()")?;
    wait_for(webview,"!document.querySelector('.selection-bar').hidden&&[...document.querySelectorAll('.selection-bar button')].map(b=>b.textContent).join()==='Bearbeiten,Kopieren,Ausschneiden,Löschen'")?;
    evaluate(webview,"[...document.querySelectorAll('.selection-bar button')].find(b=>b.textContent==='Bearbeiten').click();true")?;
    wait_for(webview,"!!document.querySelector('.text-editor textarea')&&document.querySelector('.selection-bar').hidden")?;
    evaluate(webview,"document.querySelector('.text-editor textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true")?;
    wait_for(webview,"!document.querySelector('.text-editor')")?;
    // Let the next tap count as a new tap, not as the second half of a double tap (450 ms).
    thread::sleep(Duration::from_millis(600));
    // Delete and undo.
    evaluate(webview,"(() => {const r=document.querySelector('.text-layer .text-box').getBoundingClientRect(),send=(phase,buttons)=>window.dispatchEvent(new CustomEvent('livemitschrift-native-input',{detail:{phase,x:r.left+20,y:r.top+10,pointerType:'mouse',pressure:0,buttons,button:0,eraser:false}}));send('down',1);send('up',0);return true;})()")?;
    wait_for(webview,"!document.querySelector('.text-selection').hidden")?;
    evaluate(webview,"document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Backspace',bubbles:true}));true")?;
    wait_for(webview,"document.querySelectorAll('.text-layer .text-box').length===0")?;
    action(webview,"undo")?;
    wait_for(webview,"document.querySelectorAll('.text-layer .text-box').length===1")?;
    println!("TEXTS_PASS bundled font widths match the metrics table in WebKit; create, wrap, link, identical reader lines, lasso select, width, double-tap edit, delete and undo");
    println!("LIBRARY_PASS native vector PDF export, portable backup, safe copied restore, rename, durable publish and HTTP reader");
    fs::write(directory.join("library-passed"),"ready")?;Ok(())
}

fn sync_seed(webview:&Webview<Wry>,directory:&Path)->TestResult<()> {
    saved(webview,1)?;
    wait_for(webview,"!document.querySelector('#toolbar .brand')&&document.title.startsWith('LiveMitschrift')")?;
    evaluate(webview,&format!("document.getElementById('share-key').value='dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd';document.getElementById('share-server').value={};document.getElementById('share-toggle').click();true",serde_json::to_string(&std::env::var("LIVEMITSCHRIFT_LIVE_SMOKE_SERVER")?)?))?;
    wait_for(webview,"document.getElementById('share-toggle').textContent==='Synchronisation anhalten'&&!document.querySelector('[data-action=pen]').disabled")?;
    draw(webview,400.0,400.0)?;saved(webview,2)?;
    println!("DURABLE_PASS native offline input and opt-in target committed before normal close");
    fs::write(directory.join("seed-passed"),"ready")?;Ok(())
}
fn sync_resume(webview:&Webview<Wry>,directory:&Path)->TestResult<()> {
    saved(webview,2)?;
    wait_for(webview,"document.getElementById('share-status').dataset.state==='live'")?;
    let url=evaluate(webview,"document.getElementById('viewer-link').href")?.as_str().ok_or("Missing read link")?.to_owned();
    let reader=WebviewWindowBuilder::new(webview.app_handle(),"sync-brand-reader",WebviewUrl::External(url.parse()?)).initialization_script(READER_GERMAN).title("LiveMitschrift · Browsertest").inner_size(900.0,800.0).build()?;
    wait_for(reader.as_ref(),"document.querySelector('#toolbar .brand')?.textContent==='LiveMitschrift'&&document.title.includes('LiveMitschrift')")?;
    fs::write(directory.join("read-url"),url)?;
    println!("BRAND_PASS editor toolbar has no product name; HTTP viewer shows LiveMitschrift");
    println!("DURABLE_PASS native automatic restart confirms retained offline changes without replacing local ink");
    fs::write(directory.join("resume-passed"),"ready")?;Ok(())
}

fn sync_denied(webview:&Webview<Wry>,directory:&Path)->TestResult<()> {
    saved(webview,2)?;
    wait_for(webview,"document.getElementById('share-status').dataset.state==='error'&&document.getElementById('share-status').textContent.includes('Zugangsschlüssel')")?;
    println!("AUTH_PASS native publisher rejects the wrong operator key and retains local saved ink");
    fs::write(directory.join("denied-passed"),"ready")?;Ok(())
}

fn run(webview:&Webview<Wry>)->TestResult<()>{
    let directory=PathBuf::from(std::env::var_os("LIVEMITSCHRIFT_STORAGE_SMOKE_DIR").ok_or("Missing isolated directory")?);
    let main=webview.app_handle().get_webview_window("main").ok_or("Missing main window")?;
    main.show()?;main.set_focus()?;
    let mode=std::env::var("LIVEMITSCHRIFT_STORAGE_SMOKE_MODE")?;
    if mode=="workflow-tools-manual" {
        saved(webview,1)?;main.set_title("LiveMitschrift · Gesten- und Stifttest")?;
        println!("TOOLS_READY isolated pinch/zoom-lock/lower-button test");return Ok(());
    }
    if mode=="workflow-input-manual" {
        saved(webview,0)?;main.set_title("LiveMitschrift · Wacom-Eingabemessung")?;
        evaluate(webview,"document.getElementById('diagnostics-dialog').showModal();true")?;
        fs::write(directory.join("input-ready"),"ready")?;
        println!("INPUT_READY isolated Wacom measurement; use Stiftrate vergleichen");
        return Ok(());
    }
    if mode=="workflow-input-bridge" {
        saved(webview,0)?;
        evaluate(webview,"document.getElementById('profile-start').click();true")?;
        for label in ["Messung 1/2","Messung 2/2"] {
            wait_for(webview,&format!("document.getElementById('profile-phase').textContent.startsWith({})",serde_json::to_string(label)?))?;
            let bounds=evaluate(webview,"(() => {const r=document.getElementById('paper').getBoundingClientRect();return {x:r.left+r.width/2,y:400};})()")?;
            crate::tablet::probe_bridge(webview,bounds["x"].as_f64().ok_or("Missing x")?,bounds["y"].as_f64().ok_or("Missing y")?,240,8)?;
        }
        wait_for(webview,"document.getElementById('profile-file').textContent.startsWith('Messprotokoll:')")?;
        println!("INPUT_PASS known 240 Hz producer traversed Rust/WebKit/input/rendering in both settings");
        main.close()?;return Ok(());
    }
    match std::env::var("LIVEMITSCHRIFT_STORAGE_SMOKE_MODE")?.as_str(){"workflow-local"=>local(webview,&directory)?,"workflow-live"=>live(webview,&directory)?,"workflow-reopen"=>reopen(webview,&directory)?,"workflow-keychain-locked"=>locked_credentials(webview,&directory)?,"workflow-library"=>library(webview,&directory)?,"workflow-sync-seed"=>sync_seed(webview,&directory)?,"workflow-sync-resume"=>sync_resume(webview,&directory)?,"workflow-sync-denied"=>sync_denied(webview,&directory)?,_=>return Err("Unknown workflow test".into())}
    webview.app_handle().get_webview_window("main").ok_or("Missing main window")?.close()?;thread::sleep(Duration::from_secs(5));Err("App did not close after saving".into())
}
pub fn init()->TauriPlugin<Wry>{
    Builder::new("workflow-smoke-test").on_page_load(|webview,payload|{
        if webview.label()=="main"&&std::env::var("LIVEMITSCHRIFT_STORAGE_SMOKE_MODE").unwrap_or_default().starts_with("workflow-")&&matches!(payload.event(),tauri::webview::PageLoadEvent::Finished){let webview=webview.clone();thread::spawn(move||if let Err(error)=run(&webview){eprintln!("WORKFLOW_FAIL {error}");webview.app_handle().state::<crate::persistence::Lifecycle>().allow_exit.store(true,std::sync::atomic::Ordering::Relaxed);webview.app_handle().exit(1);});}
    }).build()
}
