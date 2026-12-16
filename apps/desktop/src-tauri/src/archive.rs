//! Portable, versioned ZIP backups. Import always creates a separate notebook.
use super::notebooks::{identity, new_id, random_hex, title, validate_grid, validate_image, validate_notebook_background, validate_text, MAX_FOLDERS, MAX_PAGE_IMAGES, MAX_PAGE_TEXTS};
use super::*;
use std::{
    collections::HashSet,
    io::{Cursor, Read, Write},
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

use crate::image_assets::{MAX_IMAGE_BYTES, MAX_NOTEBOOK_IMAGES};
use crate::pdf_assets::{MAX_NOTEBOOK_PDFS, MAX_NOTEBOOK_PDF_BYTES, MAX_PDF_BYTES};

const MAX_MANIFEST: u64 = 16_000_000;
/// Image bytes per backup; images are downscaled when inserted, so this is generous.
const MAX_NOTEBOOK_IMAGE_BYTES: usize = 500_000_000;
/// Manifest plus all PDFs and images; ZIP entries are stored uncompressed.
pub const MAX_ARCHIVE: u64 = MAX_MANIFEST + MAX_NOTEBOOK_PDF_BYTES as u64 + MAX_NOTEBOOK_IMAGE_BYTES as u64 + 4_000_000;
/// Version 1 has no images or text boxes; it is still written for notebooks
/// without them, so such backups stay readable by older releases.
const VERSION_WITH_OBJECTS: u32 = 2;
/// Written only for notebooks with folders (release 0.7).
const VERSION_WITH_FOLDERS: u32 = 3;

/// Content-addressed resources referenced by a notebook, and whether it has text boxes.
struct Assets { pdfs: HashSet<String>, images: HashSet<String>, texts: bool }
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    format: String,
    version: u32,
    notebook: Notebook,
}

fn validate(notebook: &Notebook) -> StorageResult<Assets> {
    title(&notebook.title)?;
    let mut ids = HashSet::new();
    let mut assets = HashSet::new();
    let mut images = HashSet::new();
    let mut texts = false;
    let mut pages = 0;
    let mut points = 0;
    if notebook.topics.is_empty() || notebook.topics.len() > 1000 {
        return Err("Invalid backup topic count.".into());
    }
    let mut folders = HashSet::new();
    if notebook.folders.len() > MAX_FOLDERS {
        return Err("Invalid backup folder count.".into());
    }
    for folder in &notebook.folders {
        title(&folder.title)?;
        if !identity(&folder.id) || !folders.insert(&folder.id) {
            return Err("Invalid backup folder identity.".into());
        }
    }
    for grid in notebook.grid.iter().chain(notebook.topics.iter().flat_map(|topic| topic.grid.iter().chain(topic.pages.iter().flat_map(|page| &page.grid)))) {
        validate_grid(grid)?;
    }
    for topic in &notebook.topics {
        title(&topic.title)?;
        if topic.folder.as_ref().is_some_and(|folder| !folders.contains(folder)) {
            return Err("Unknown backup folder.".into());
        }
        if !identity(&topic.id) || !ids.insert(topic.id.clone()) || topic.pages.is_empty() {
            return Err("Invalid backup topic identity/pages.".into());
        }
        for page in &topic.pages {
            pages += 1;
            title(&page.title)?;
            if pages > 1000
                || !identity(&page.id)
                || !ids.insert(page.id.clone())
                || page.width != 1200.0
                || !page.height.is_finite()
                || page.height <= 0.0
                || page.height > MAX_PAGE_HEIGHT
                || page.next_order < 0
                || page.next_order > 9_007_199_254_740_991
                || page.strokes.len() > 50000
            {
                return Err("Invalid backup page.".into());
            }
            if let Some(pdf) = &page.background {
                validate_notebook_background(pdf)?;
                assets.insert(pdf.asset_id.clone());
            }
            let mut orders = HashSet::new();
            for stroke in &page.strokes {
                validate_stroke(
                    stroke,
                    &PageSize {
                        width: page.width,
                        height: page.height,
                    },
                )?;
                points += stroke.points.len();
                if !identity(&stroke.id)
                    || !ids.insert(stroke.id.clone())
                    || stroke.order.is_none_or(|order| {
                        order < 0 || order >= page.next_order || !orders.insert(order)
                    })
                    || points > 2_000_000
                {
                    return Err("Invalid backup stroke identity/order/count.".into());
                }
            }
            if page.images.len() > MAX_PAGE_IMAGES {
                return Err("Too many images on a backup page.".into());
            }
            for image in &page.images {
                validate_image(image, &PageSize { width: page.width, height: page.height })?;
                if !ids.insert(image.id.clone()) || image.order >= page.next_order {
                    return Err("Invalid backup image identity/order.".into());
                }
                images.insert(image.asset_id.clone());
            }
            if page.texts.len() > MAX_PAGE_TEXTS {
                return Err("Too many text boxes on a backup page.".into());
            }
            for text in &page.texts {
                validate_text(text, &PageSize { width: page.width, height: page.height })?;
                if !ids.insert(text.id.clone()) || text.order >= page.next_order {
                    return Err("Invalid backup text box identity/order.".into());
                }
                texts = true;
            }
        }
    }
    if assets.len() > MAX_NOTEBOOK_PDFS {
        return Err(format!("Backup exceeds PDF resource limit ({MAX_NOTEBOOK_PDFS}).").into());
    }
    if images.len() > MAX_NOTEBOOK_IMAGES {
        return Err(format!("Backup exceeds image limit ({MAX_NOTEBOOK_IMAGES}).").into());
    }
    Ok(Assets { pdfs: assets, images, texts })
}

impl Database {
    pub fn backup_notebook(&self, id: &str) -> StorageResult<Vec<u8>> {
        let notebook = self.notebook(id)?.notebook;
        let assets = validate(&notebook)?;
        let manifest = serde_json::to_vec(&Manifest {
            format: "LiveMitschrift".into(),
            version: if !notebook.folders.is_empty() { VERSION_WITH_FOLDERS } else if assets.images.is_empty() && !assets.texts { 1 } else { VERSION_WITH_OBJECTS },
            notebook,
        })?;
        if manifest.len() as u64 > MAX_MANIFEST {
            return Err("Notebook exceeds backup limit (16 MB).".into());
        }
        let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        archive.start_file("notebook.json", options)?;
        archive.write_all(&manifest)?;
        let mut total = 0;
        for asset in assets.pdfs {
            let bytes = self.read_pdf(&asset)?;
            total += bytes.len();
            if total > MAX_NOTEBOOK_PDF_BYTES {
                return Err("Notebook PDFs exceed 500 MB.".into());
            }
            archive.start_file(format!("pdf/{asset}.pdf"), options)?;
            archive.write_all(&bytes)?;
        }
        let mut total = 0;
        for asset in assets.images {
            let bytes = self.read_image(&asset)?;
            total += bytes.len();
            if total > MAX_NOTEBOOK_IMAGE_BYTES {
                return Err("Notebook images exceed 500 MB.".into());
            }
            archive.start_file(format!("image/{asset}.image"), options)?;
            archive.write_all(&bytes)?;
        }
        Ok(archive.finish()?.into_inner())
    }
    pub fn restore_notebook(&mut self, bytes: &[u8]) -> StorageResult<String> {
        if bytes.len() as u64 > MAX_ARCHIVE {
            return Err("Backup exceeds 1 GB.".into());
        }
        let mut archive = ZipArchive::new(Cursor::new(bytes))?;
        if archive.len() > MAX_NOTEBOOK_PDFS + MAX_NOTEBOOK_IMAGES + 1 {
            return Err("Too many backup entries.".into());
        }
        let mut names = HashSet::new();
        let mut total = 0;
        for index in 0..archive.len() {
            let entry = archive.by_index(index)?;
            total += entry.size();
            // zip 9 rejects names it cannot decode unambiguously instead of guessing.
            let name = entry.name()?.into_owned();
            let limit = if name == "notebook.json" { MAX_MANIFEST } else if name.starts_with("image/") { MAX_IMAGE_BYTES as u64 } else { MAX_PDF_BYTES as u64 };
            if !names.insert(name)
                || entry.size() > limit
                || total > MAX_ARCHIVE
            {
                return Err("Invalid backup entry/size.".into());
            }
        }
        let mut data = Vec::new();
        archive
            .by_name("notebook.json")?
            .take(MAX_MANIFEST + 1)
            .read_to_end(&mut data)?;
        if data.len() as u64 > MAX_MANIFEST {
            return Err("Backup manifest is too large.".into());
        }
        let Manifest {
            format,
            version,
            mut notebook,
        } = serde_json::from_slice(&data)?;
        if format != "LiveMitschrift" || !(1..=VERSION_WITH_FOLDERS).contains(&version) {
            return Err("Unsupported LiveMitschrift backup version.".into());
        }
        let Assets { pdfs: assets, images, texts } = validate(&notebook)?;
        if version == 1 && (!images.is_empty() || texts) {
            return Err("Backup version 1 cannot contain images or text boxes.".into());
        }
        if version < VERSION_WITH_FOLDERS && !notebook.folders.is_empty() {
            return Err("This backup version cannot contain folders.".into());
        }
        let expected: HashSet<_> = std::iter::once("notebook.json".to_owned())
            .chain(assets.iter().map(|id| format!("pdf/{id}.pdf")))
            .chain(images.iter().map(|id| format!("image/{id}.image")))
            .collect();
        if names != expected {
            return Err("Backup resources do not match its manifest.".into());
        }
        // No extraction paths are used. Verify every hash before creating references.
        let mut resources = Vec::new();
        for asset in assets {
            let mut bytes = Vec::new();
            archive
                .by_name(&format!("pdf/{asset}.pdf"))?
                .take(MAX_PDF_BYTES as u64 + 1)
                .read_to_end(&mut bytes)?;
            if bytes.len() > MAX_PDF_BYTES
                || !bytes.starts_with(b"%PDF-")
                || crate::pdf_assets::sha256_hex(&bytes) != asset
            {
                return Err("Damaged backup PDF.".into());
            }
            resources.push(bytes);
        }
        let mut image_files = Vec::new();
        for asset in images {
            let mut bytes = Vec::new();
            archive
                .by_name(&format!("image/{asset}.image"))?
                .take(MAX_IMAGE_BYTES as u64 + 1)
                .read_to_end(&mut bytes)?;
            if crate::image_assets::validate(&bytes).is_err() || crate::pdf_assets::sha256_hex(&bytes) != asset {
                return Err("Damaged backup image.".into());
            }
            image_files.push(bytes);
        }
        for bytes in resources {
            self.store_pdf(&bytes)?;
        }
        for bytes in image_files {
            self.store_image(&bytes)?;
        }
        notebook.id = new_id("book")?;
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let grid = |grid: &Option<Grid>| grid.as_ref().map(serde_json::to_string).transpose();
        tx.execute("INSERT INTO documents(id,title,secret,position,grid) SELECT ?1,?2,?3,COALESCE(MAX(position)+1,0),?4 FROM documents",params![notebook.id,notebook.title,random_hex(32)?,grid(&notebook.grid)?])?;
        let mut folder_ids = std::collections::HashMap::new();
        for (position, folder) in notebook.folders.iter().enumerate() {
            let id = new_id("folder")?;
            tx.execute("INSERT INTO folders VALUES(?1,?2,?3,?4)", params![id, notebook.id, folder.title, position as i64])?;
            folder_ids.insert(folder.id.clone(), id);
        }
        for (position, topic) in notebook.topics.iter_mut().enumerate() {
            topic.id = new_id("topic")?;
            topic.folder = topic.folder.as_ref().map(|folder| folder_ids[folder].clone());
            tx.execute(
                "INSERT INTO topics(id,document_id,title,position,folder_id,grid) VALUES(?1,?2,?3,?4,?5,?6)",
                params![topic.id, notebook.id, topic.title, position as i64, topic.folder, grid(&topic.grid)?],
            )?;
            for (position, page) in topic.pages.iter_mut().enumerate() {
                page.id = new_id("page")?;
                tx.execute("INSERT INTO pages(id,document_id,width,height,background,topic_id,title,position,next_order,grid) VALUES(?1,?2,1200,?3,?4,?5,?6,?7,?8,?9)",params![page.id,notebook.id,page.height,page.background.as_ref().map(serde_json::to_string).transpose()?,topic.id,page.title,position as i64,page.next_order,grid(&page.grid)?])?;
                for stroke in &mut page.strokes {
                    stroke.id = new_id("stroke")?;
                    tx.execute(
                        "INSERT INTO strokes VALUES(?1,?2,?3,?4)",
                        params![
                            stroke.id,
                            page.id,
                            stroke.order,
                            serde_json::to_string(stroke)?
                        ],
                    )?;
                }
                for image in &mut page.images {
                    image.id = new_id("image")?;
                    tx.execute("INSERT INTO images VALUES(?1,?2,?3,?4)", params![image.id, page.id, image.order, serde_json::to_string(image)?])?;
                }
                for text in &mut page.texts {
                    text.id = new_id("text")?;
                    tx.execute("INSERT INTO texts VALUES(?1,?2,?3,?4)", params![text.id, page.id, text.order, serde_json::to_string(text)?])?;
                }
            }
        }
        super::sync::queue_structure(&tx, &notebook.id)?;
        tx.commit()?;
        Ok(notebook.id)
    }
}

