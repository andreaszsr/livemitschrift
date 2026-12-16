//! Notebook metadata and idempotent, transactional page edits over release schema 1.
use super::*;
use std::collections::{BTreeMap, HashSet};

pub const MAX_PAGE_HEIGHT: f64 = 1_000_000_000.0;
pub const MAX_PAGE_IMAGES: usize = 50;
/// Smallest placed side in document units (matches packages/core).
const MIN_IMAGE_SIZE: f64 = 12.0;

pub const MAX_PAGE_TEXTS: usize = 50;
pub const MAX_FOLDERS: usize = 200;
const MAX_TEXT_LENGTH: usize = 5000;
const MIN_TEXT_WIDTH: f64 = 60.0;

/// A typed text box; its height follows from the text layout and is not stored.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PageText {
    pub id: String, pub x: f64, pub y: f64, pub width: f64, pub text: String,
    pub size: String, pub color: String, pub code: bool, pub order: i64,
}

/// An image placed on a page; the bytes are a content-addressed local asset.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PageImage {
    pub id: String, pub asset_id: String, pub x: f64, pub y: f64, pub width: f64, pub height: f64, pub order: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotebookInfo { pub id: String, pub title: String }
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub notebooks: Vec<NotebookInfo>,
    pub preferences: BTreeMap<String, String>,
    #[serde(rename="syncTargets")] pub sync_targets: Vec<SyncTarget>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all="camelCase")]
pub struct SyncTarget { pub notebook_id:String, pub server:String }
/// Page grid; the spacing is in millimetres on a page of A4 width.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Grid { pub style: String, pub spacing: u32 }
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotePage {
    pub id: String, pub title: String, pub width: f64, pub height: f64,
    pub background: Option<PdfBackground>, pub strokes: Vec<Stroke>,
    /// Omitted when empty, so pages without images keep their previous JSON form.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<PageImage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub texts: Vec<PageText>,
    /// Own grid, else the topic's, else the notebook's. Omitted when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid: Option<Grid>,
    pub next_order: i64,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Topic {
    pub id: String, pub title: String, pub pages: Vec<NotePage>,
    /// Omitted at the top level, so topics keep their previous JSON form.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid: Option<Grid>,
}
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Folder { pub id: String, pub title: String }
/// Target of a topic when folders and topics are arranged; no folder means top level.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TopicPlace { pub id: String, pub folder: Option<String> }
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Notebook {
    pub id: String, pub title: String, pub topics: Vec<Topic>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<Folder>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid: Option<Grid>,
}
#[derive(Debug, Serialize)]
pub struct NotebookLoad { pub notebook: Notebook, pub secret: String }
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PageEdit {
    pub id: String, pub page_id: String, pub insert: Vec<Stroke>, pub remove: Vec<String>,
    // Omitted when empty: stroke-only edits keep their digest and stay readable for older servers.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub insert_images: Vec<PageImage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub remove_images: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub insert_texts: Vec<PageText>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub remove_texts: Vec<String>,
    pub height: f64,
}

pub(super) fn random_hex(bytes: usize) -> StorageResult<String> {
    let mut data = vec![0u8; bytes];
    getrandom::fill(&mut data).map_err(|error| format!("Cannot generate a local identity: {error}"))?;
    Ok(data.iter().map(|byte| format!("{byte:02x}")).collect())
}
pub(super) fn new_id(prefix: &str) -> StorageResult<String> { Ok(format!("{prefix}-{}", random_hex(16)?)) }
pub(super) fn title(value: &str) -> StorageResult<()> {
    if value.trim().is_empty() || value.chars().count() > 200 { return Err("A title must contain 1 to 200 characters.".into()); } Ok(())
}
/// A notebook always has a topic to write on: insert the blank one it starts with.
pub(super) fn insert_first_topic(tx: &rusqlite::Transaction<'_>, book: &str) -> StorageResult<()> {
    let (topic, page) = (new_id("topic")?, new_id("page")?);
    tx.execute("INSERT INTO topics(id,document_id,title,position) VALUES(?1,?2,'Mitschrift',0)", params![topic, book])?;
    tx.execute("INSERT INTO pages(id,document_id,width,height,topic_id,title,position) VALUES(?1,?2,1200,1600,?3,'Seite 1',0)", params![page, book, topic])?;
    Ok(())
}
pub(super) fn identity(value: &str) -> bool { !value.is_empty() && value.len() <= 80 && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') }


impl Database {
    pub fn library(&self) -> StorageResult<Library> {
        let notebooks = self.connection.prepare("SELECT id,title FROM documents ORDER BY position,rowid")?
            .query_map([], |row| Ok(NotebookInfo { id: row.get(0)?, title: row.get(1)? }))?.collect::<Result<Vec<_>, _>>()?;
        let preferences = self.connection.prepare("SELECT key,value FROM preferences")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<Result<BTreeMap<_, _>, _>>()?;
        let sync_targets=self.connection.prepare("SELECT document_id,server FROM sync_targets WHERE enabled=1")?
            .query_map([],|r|Ok(SyncTarget{notebook_id:r.get(0)?,server:r.get(1)?}))?.collect::<Result<Vec<_>,_>>()?;
        Ok(Library { notebooks, preferences, sync_targets })
    }

    pub fn notebook(&self, id: &str) -> StorageResult<NotebookLoad> { read_notebook(&self.connection, id) }

    pub fn preference(&mut self, key: &str, value: &str) -> StorageResult<()> {
        if key.is_empty() || key.len()>100 || value.len()>65_536 { return Err("Invalid local preference.".into()); }
        self.connection.execute("INSERT INTO preferences VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key,value])?;
        Ok(())
    }

    pub fn create_notebook(&mut self, name: &str) -> StorageResult<String> {
        title(name)?; let id=new_id("book")?;
        let transaction=self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        transaction.execute("INSERT INTO documents(id,title,secret,position) SELECT ?1,?2,?3,COALESCE(MAX(position)+1,0) FROM documents",params![id,name,random_hex(32)?])?;
        insert_first_topic(&transaction, &id)?;
        super::sync::queue_structure(&transaction, &id)?; transaction.commit()?; Ok(id)
    }

    pub fn create_topic(&mut self, notebook: &str, name: &str, backgrounds: &[Option<PdfBackground>]) -> StorageResult<String> {
        title(name)?; if backgrounds.len()>1000 {return Err("A topic supports at most 1000 pages.".into());}
        let mut assets=HashSet::new();
        for pdf in backgrounds.iter().flatten() {validate_notebook_background(pdf)?;if assets.insert(&pdf.asset_id){self.read_pdf(&pdf.asset_id)?;}}
        let id=new_id("topic")?; let transaction=self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        transaction.query_row("SELECT id FROM documents WHERE id=?1",[notebook],|row|row.get::<_,String>(0))?;
        let existing:i64=transaction.query_row("SELECT count(*) FROM pages WHERE document_id=?1",[notebook],|row|row.get(0))?;
        if existing+backgrounds.len().max(1) as i64>1000{return Err("Notebook page limit reached (1000).".into());}
        transaction.execute("INSERT INTO topics(id,document_id,title,position) SELECT ?1,?2,?3,COALESCE(MAX(position)+1,0) FROM topics WHERE document_id=?2",params![id,notebook,name])?;
        let empty=[None]; let pages=if backgrounds.is_empty(){&empty[..]}else{backgrounds};
        for (index,background) in pages.iter().enumerate(){
            let height=background.as_ref().map(|pdf|(1200.0*pdf.height/pdf.width+800.0).max(1600.0)).unwrap_or(1600.0);
            if height>MAX_PAGE_HEIGHT{return Err("PDF page dimensions are too large.".into());}
            transaction.execute("INSERT INTO pages(id,document_id,width,height,background,topic_id,title,position) VALUES(?1,?2,1200,?3,?4,?5,?6,?7)",
                params![new_id("page")?,notebook,height,background.as_ref().map(serde_json::to_string).transpose()?,id,format!("Seite {}",index+1),index as i64])?;
        }
        super::sync::queue_structure(&transaction, &notebook)?; transaction.commit()?; Ok(id)
    }

    pub fn insert_blank_page(&mut self, after: &str) -> StorageResult<String> {
        let (notebook,topic,position):(String,String,i64)=self.connection.query_row("SELECT document_id,topic_id,position FROM pages WHERE id=?1",[after],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        let id=new_id("page")?; let transaction=self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let count:i64=transaction.query_row("SELECT count(*) FROM pages WHERE document_id=?1",[&notebook],|r|r.get(0))?;
        if count>=1000{return Err("Notebook page limit reached (1000).".into());}
        transaction.execute("UPDATE pages SET position=position+10000 WHERE topic_id=?1 AND position>?2",params![topic,position])?;
        transaction.execute("UPDATE pages SET position=position-9999 WHERE topic_id=?1 AND position>=10000",[&topic])?;
        transaction.execute("INSERT INTO pages(id,document_id,width,height,topic_id,title,position) VALUES(?1,?2,1200,1600,?3,'Leere Seite',?4)",params![id,notebook,topic,position+1])?;
        super::sync::queue_structure(&transaction, &notebook)?; transaction.commit()?; Ok(id)
    }

    pub fn edit_page(&mut self, edit: &PageEdit) -> StorageResult<()> {
        if !identity(&edit.id)||!identity(&edit.page_id)||!edit.height.is_finite()||edit.height<=0.0||edit.height>MAX_PAGE_HEIGHT
            ||edit.insert.len()>1000||edit.remove.len()>1000||edit.remove.iter().any(|id|!identity(id))
            ||edit.insert_images.len()>MAX_PAGE_IMAGES||edit.remove_images.len()>MAX_PAGE_IMAGES||edit.remove_images.iter().any(|id|!identity(id))
            ||edit.insert_texts.len()>MAX_PAGE_TEXTS||edit.remove_texts.len()>MAX_PAGE_TEXTS||edit.remove_texts.iter().any(|id|!identity(id)) {return Err("Invalid page edit.".into());}
        let digest=crate::pdf_assets::sha256_hex(serde_json::to_vec(edit)?);
        let transaction=self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(existing)=transaction.query_row("SELECT digest FROM applied_edits WHERE id=?1",[&edit.id],|row|row.get::<_,String>(0)).optional()?{
            if existing!=digest{return Err("A different edit uses the same identity.".into());}return Ok(());
        }
        let (width,height):(f64,f64)=transaction.query_row("SELECT width,height FROM pages WHERE id=?1",[&edit.page_id],|r|Ok((r.get(0)?,r.get(1)?)))?;
        let height=height.max(edit.height);let page=PageSize{width,height};let mut ids=HashSet::new();
        for stroke in &edit.insert{
            validate_stroke(stroke,&page)?;
            if !identity(&stroke.id)||!ids.insert(&stroke.id)||stroke.order.is_none_or(|order|order<0||order>9_007_199_254_740_990){return Err("Invalid stroke order or identity.".into());}
        }
        for id in &edit.remove {transaction.execute("DELETE FROM strokes WHERE page_id=?1 AND id=?2",params![edit.page_id,id])?;}
        for stroke in &edit.insert{
            let order=stroke.order.unwrap();
            let existing:Option<(String,i64,String)>=transaction.query_row("SELECT page_id,position,data FROM strokes WHERE id=?1",[&stroke.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
            if let Some((page,position,data))=existing{
                let mut stored:Stroke=serde_json::from_str(&data)?;stored.order=Some(position);
                if page!=edit.page_id||stored!=*stroke{return Err("Conflicting stored stroke.".into());}
            }else{transaction.execute("INSERT INTO strokes VALUES(?1,?2,?3,?4)",params![stroke.id,edit.page_id,order,serde_json::to_string(stroke)?])?;}
            transaction.execute("UPDATE pages SET next_order=MAX(next_order,?1) WHERE id=?2",params![order+1,edit.page_id])?;
        }
        let mut image_ids=HashSet::new();
        for image in &edit.insert_images{
            validate_image(image,&page)?;
            if !image_ids.insert(&image.id){return Err("Duplicate image identity.".into());}
            // The file must be stored before the page references it.
            if !crate::image_assets::exists(&self.image_directory,&image.asset_id){return Err("The image file is missing locally.".into());}
        }
        for id in &edit.remove_images {transaction.execute("DELETE FROM images WHERE page_id=?1 AND id=?2",params![edit.page_id,id])?;}
        for image in &edit.insert_images{
            let existing:Option<(String,String)>=transaction.query_row("SELECT page_id,data FROM images WHERE id=?1",[&image.id],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
            if let Some((page,data))=existing{
                let stored:PageImage=serde_json::from_str(&data)?;
                if page!=edit.page_id||stored!=*image{return Err("Conflicting stored image.".into());}
            }else{transaction.execute("INSERT INTO images VALUES(?1,?2,?3,?4)",params![image.id,edit.page_id,image.order,serde_json::to_string(image)?])?;}
            transaction.execute("UPDATE pages SET next_order=MAX(next_order,?1) WHERE id=?2",params![image.order+1,edit.page_id])?;
        }
        let mut text_ids=HashSet::new();
        for text in &edit.insert_texts{
            validate_text(text,&page)?;
            if !text_ids.insert(&text.id){return Err("Duplicate text box identity.".into());}
        }
        for id in &edit.remove_texts {transaction.execute("DELETE FROM texts WHERE page_id=?1 AND id=?2",params![edit.page_id,id])?;}
        for text in &edit.insert_texts{
            let existing:Option<(String,String)>=transaction.query_row("SELECT page_id,data FROM texts WHERE id=?1",[&text.id],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
            if let Some((page,data))=existing{
                let stored:PageText=serde_json::from_str(&data)?;
                if page!=edit.page_id||stored!=*text{return Err("Conflicting stored text box.".into());}
            }else{transaction.execute("INSERT INTO texts VALUES(?1,?2,?3,?4)",params![text.id,edit.page_id,text.order,serde_json::to_string(text)?])?;}
            transaction.execute("UPDATE pages SET next_order=MAX(next_order,?1) WHERE id=?2",params![text.order+1,edit.page_id])?;
        }
        let texts:i64=transaction.query_row("SELECT count(*) FROM texts WHERE page_id=?1",[&edit.page_id],|r|r.get(0))?;
        if texts as usize>MAX_PAGE_TEXTS{return Err(format!("LM:page-texts:{MAX_PAGE_TEXTS}").into());}
        let images:i64=transaction.query_row("SELECT count(*) FROM images WHERE page_id=?1",[&edit.page_id],|r|r.get(0))?;
        if images as usize>MAX_PAGE_IMAGES{return Err(format!("LM:page-images:{MAX_PAGE_IMAGES}").into());}
        transaction.execute("UPDATE pages SET height=?1 WHERE id=?2",params![height,edit.page_id])?;
        transaction.execute("INSERT INTO applied_edits VALUES(?1,?2,?3)",params![edit.id,edit.page_id,digest])?;
        let notebook:String=transaction.query_row("SELECT document_id FROM pages WHERE id=?1",[&edit.page_id],|r|r.get(0))?;
        super::sync::queue_change(&transaction,&notebook,&serde_json::json!({"type":"edit","edit":edit}))?;
        transaction.commit()?;Ok(())
    }
}

pub(super) fn validate_grid(grid: &Grid) -> StorageResult<()> {
    if !["none", "squares", "lines", "dots"].contains(&grid.style.as_str()) || ![4, 5, 8, 10].contains(&grid.spacing) {
        return Err("Invalid page grid.".into());
    }
    Ok(())
}

pub(super) fn read_grid(data: Option<String>) -> StorageResult<Option<Grid>> {
    let grid: Option<Grid> = data.map(|data| serde_json::from_str(&data)).transpose()?;
    if let Some(grid) = &grid { validate_grid(grid)?; }
    Ok(grid)
}

/// Until release 0.6 grids were private preferences (`grid:<notebook>`). They become part
/// of the notebook; the queued structure change publishes them for shared notebooks.
pub(super) fn adopt_grid_preferences(tx: &rusqlite::Transaction<'_>) -> StorageResult<()> {
    let books = tx.prepare("SELECT id FROM documents")?.query_map([], |row| row.get(0))?.collect::<Result<Vec<String>, _>>()?;
    for book in books {
        let key = format!("grid:{book}");
        let Some(stored) = tx.query_row("SELECT value FROM preferences WHERE key=?1", [&key], |row| row.get::<_, String>(0)).optional()? else { continue };
        // Like the app before: invalid parts are dropped, they must not block the start.
        let stored: serde_json::Value = serde_json::from_str(&stored).unwrap_or_default();
        let valid = |value: &serde_json::Value| -> Option<String> {
            let grid = Grid { style: value.get("style")?.as_str()?.into(), spacing: value.get("spacing")?.as_u64()?.try_into().ok()? };
            validate_grid(&grid).ok()?;
            serde_json::to_string(&grid).ok()
        };
        let mut changed = 0;
        if let Some(grid) = stored.get("default").filter(|grid| grid.get("style").is_some_and(|style| style != "none")).and_then(valid) {
            changed += tx.execute("UPDATE documents SET grid=?1 WHERE id=?2", params![grid, book])?;
        }
        for table in ["topics", "pages"] {
            for (id, grid) in stored.get(table).and_then(|entries| entries.as_object()).into_iter().flatten() {
                if let Some(grid) = valid(grid) {
                    changed += tx.execute(&format!("UPDATE {table} SET grid=?1 WHERE id=?2 AND document_id=?3"), params![grid, id, book])?;
                }
            }
        }
        tx.execute("DELETE FROM preferences WHERE key=?1", [&key])?;
        if changed > 0 { super::sync::queue_structure(tx, &book)?; }
    }
    Ok(())
}

pub(super) fn validate_image(image:&PageImage,page:&PageSize)->StorageResult<()>{
    let finite=[image.x,image.y,image.width,image.height].iter().all(|v|v.is_finite());
    // A thousandth of a unit absorbs rounding at the page edge, as in packages/core.
    if !identity(&image.id)||image.asset_id.len()!=64||!image.asset_id.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b))||!finite
        ||image.x<0.0||image.y<0.0||image.width<MIN_IMAGE_SIZE||image.height<MIN_IMAGE_SIZE
        ||image.x+image.width>page.width+1e-3||image.y+image.height>page.height+1e-3||image.order<0||image.order>9_007_199_254_740_990{
        return Err("Invalid image placement.".into());
    }
    Ok(())
}

pub(super) fn validate_text(text:&PageText,page:&PageSize)->StorageResult<()>{
    let finite=[text.x,text.y,text.width].iter().all(|v|v.is_finite());
    let color=text.color.len()==7&&text.color.starts_with('#')&&text.color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit);
    if !identity(&text.id)||!finite||text.x<0.0||text.y<0.0||text.y>page.height||text.width<MIN_TEXT_WIDTH||text.x+text.width>page.width+1e-3
        ||text.text.trim().is_empty()||text.text.chars().count()>MAX_TEXT_LENGTH||!["small","medium","large"].contains(&text.size.as_str())
        ||!color||text.order<0||text.order>9_007_199_254_740_990{
        return Err("Invalid text box.".into());
    }
    Ok(())
}

pub(super) fn validate_notebook_background(pdf:&PdfBackground)->StorageResult<()>{
    if pdf.asset_id.len()!=64||!pdf.asset_id.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b))||pdf.name.is_empty()||pdf.name.chars().count()>200
        ||pdf.fit_height.is_some_and(|height|!height.is_finite()||height<=0.0||height>MAX_PAGE_HEIGHT)||pdf.page_number==0||pdf.page_number>1000||!pdf.width.is_finite()||!pdf.height.is_finite()||pdf.width<=0.0||pdf.height<=0.0{return Err("Invalid PDF page metadata.".into());}Ok(())
}

pub(super) fn read_notebook(connection: &Connection, id: &str) -> StorageResult<NotebookLoad> {
    let (title, secret, grid): (String, String, Option<String>) = connection.query_row("SELECT title,secret,grid FROM documents WHERE id=?1", [id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)))?;
    let folders = read_folders(connection, id)?;
    let topics: Vec<(String,String,Option<String>,Option<String>)> = connection.prepare("SELECT id,title,folder_id,grid FROM topics WHERE document_id=?1 ORDER BY position")?
        .query_map([id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)))?.collect::<Result<_, _>>()?;
    let mut loaded = Vec::new();
    for (topic_id,title,folder,grid) in topics {
        let ids = connection.prepare("SELECT id FROM pages WHERE topic_id=?1 ORDER BY position")?
            .query_map([&topic_id], |row| row.get(0))?.collect::<Result<Vec<String>, _>>()?;
        let pages = ids.iter().map(|id| read_page(connection, id)).collect::<StorageResult<Vec<_>>>()?;
        if pages.is_empty() { return Err("Stored topic has no pages.".into()); }
        loaded.push(Topic { id: topic_id, title, pages, folder, grid: read_grid(grid)? });
    }
    if loaded.is_empty() { return Err("Stored notebook has no topics.".into()); }
    Ok(NotebookLoad { notebook: Notebook { id: id.into(), title, topics: loaded, folders, grid: read_grid(grid)? }, secret })
}

pub(super) fn read_folders(connection: &Connection, id: &str) -> StorageResult<Vec<Folder>> {
    Ok(connection.prepare("SELECT id,title FROM folders WHERE document_id=?1 ORDER BY position")?
        .query_map([id], |row| Ok(Folder { id: row.get(0)?, title: row.get(1)? }))?.collect::<Result<_, _>>()?)
}

fn read_page(connection: &Connection, id: &str) -> StorageResult<NotePage> {
    let (title,width,height,background,next_order,grid): (String,f64,f64,Option<String>,i64,Option<String>) = connection.query_row(
        "SELECT title,width,height,background,next_order,grid FROM pages WHERE id=?1", [id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?)))?;
    if width != 1200.0 || !height.is_finite() || height <= 0.0 || height > MAX_PAGE_HEIGHT { return Err("Invalid stored page extent.".into()); }
    let rows = connection.prepare("SELECT id,position,data FROM strokes WHERE page_id=?1 ORDER BY position")?
        .query_map([id], |row| Ok((row.get::<_,String>(0)?,row.get::<_,i64>(1)?,row.get::<_,String>(2)?)))?.collect::<Result<Vec<_>,_>>()?;
    let mut strokes = Vec::new(); let mut next = next_order;
    for (identity,position,data) in rows {
        let mut stroke: Stroke = serde_json::from_str(&data)?;
        validate_stroke(&stroke, &PageSize {width,height})?;
        if stroke.id != identity || position < 0 { return Err("Invalid stored stroke identity or order.".into()); }
        stroke.order = Some(position); next = next.max(position+1); strokes.push(stroke);
    }
    let image_rows = connection.prepare("SELECT id,data FROM images WHERE page_id=?1 ORDER BY position")?
        .query_map([id], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?)))?.collect::<Result<Vec<_>,_>>()?;
    let mut images = Vec::new();
    for (identity,data) in image_rows {
        let image: PageImage = serde_json::from_str(&data)?;
        validate_image(&image, &PageSize {width,height})?;
        if image.id != identity { return Err("Invalid stored image identity.".into()); }
        next = next.max(image.order+1); images.push(image);
    }
    let text_rows = connection.prepare("SELECT id,data FROM texts WHERE page_id=?1 ORDER BY position")?
        .query_map([id], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?)))?.collect::<Result<Vec<_>,_>>()?;
    let mut texts = Vec::new();
    for (identity,data) in text_rows {
        let text: PageText = serde_json::from_str(&data)?;
        validate_text(&text, &PageSize {width,height})?;
        if text.id != identity { return Err("Invalid stored text box identity.".into()); }
        next = next.max(text.order+1); texts.push(text);
    }
    let background: Option<PdfBackground> = background.map(|data| serde_json::from_str(&data)).transpose()?;
    if let Some(pdf)=&background { validate_notebook_background(pdf)?; }
    Ok(NotePage {id:id.into(),title,width,height,background,strokes,images,texts,grid:read_grid(grid)?,next_order:next})
}
