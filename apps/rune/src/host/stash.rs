//! Read and write the same instance-wide saved prompts as Tot's other clients.
use super::{Attachment, Host, Value, json};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;


#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Prompt {
    pub id: String,
    pub prompt: String,
    #[serde(default)]
    attachments: Vec<Value>,
    #[serde(default)]
    files: Vec<Value>,
    #[serde(default)]
    records: Vec<Value>,
    #[serde(default)]
    dropped_image_names: Vec<String>,
    #[serde(default)]
    pending_image_count: usize,
}

impl Prompt {
    pub fn file_count(&self) -> usize {
        self.attachments.len() + self.files.len()
    }

    pub fn incomplete(&self) -> bool {
        !self.records.is_empty() || !self.dropped_image_names.is_empty() || self.pending_image_count > 0
    }
}

#[derive(Deserialize)]
struct List { entries: Vec<Prompt> }

impl Host {
    pub fn saved_prompts(&self) -> Result<Vec<Prompt>, String> {
        let list: List = self.execute(self.client.get(self.origin.join("/api/prompt-stash").unwrap()))?;
        Ok(list.entries)
    }

    fn stash_request<T: serde::de::DeserializeOwned>(&self, path: &str, body: Value) -> Result<T, String> {
        self.execute(self.client.post(self.origin.join(path).unwrap())
            .header("x-tot-request", "1").json(&body))
    }

    pub fn forget_saved_prompt(&self, id: &str) -> Result<(), String> {
        let _: Value = self.stash_request("/api/prompt-stash", json!({"remove":[id]}))?;
        Ok(())
    }

    pub fn save_prompt(&self, id: &str, prompt: &str, attachments: &[Attachment]) -> Result<(), String> {
        let mut images = Vec::new();
        let mut files = Vec::new();
        let mut encoded_size = 0u64;
        for item in attachments {
            if item.is_image() {
                // The shared stash accepts at most 16 MiB of JSON per entry.
                encoded_size += item.size_bytes.div_ceil(3) * 4;
                if encoded_size > 16 * 1024 * 1024 {
                    return Err("These photos exceed the saved prompt size limit.".into());
                }
                let bytes = self.attachment_bytes(item)?;
                images.push(json!({"id":item.id,"name":item.name,"mimeType":item.mime_type,
                    "sizeBytes":item.size_bytes,"dataUrl":format!("data:{};base64,{}",item.mime_type,STANDARD.encode(bytes))}));
            } else {
                let file: Value = self.stash_request("/api/prompt-stash/file", json!({"action":"save","photoId":item.id}))?;
                if file.get("attachmentId").and_then(Value::as_str).is_none() {
                    return Err("The host could not save the file.".into());
                }
                files.push(file);
            }
        }
        let timestamp = time::OffsetDateTime::now_utc()
            .format(&time::format_description::well_known::Rfc3339).map_err(|e| e.to_string())?;
        let _: Value = self.stash_request("/api/prompt-stash", json!({"put":[{
            "id":id,"createdAt":timestamp,"prompt":prompt,"attachments":images,"files":files,"droppedImageNames":[]
        }]}))?;
        Ok(())
    }

    pub fn restore_prompt_files(&self, prompt: &Prompt) -> Result<Vec<Attachment>, String> {
        let mut restored = Vec::new();
        let result = (|| {
            for image in &prompt.attachments {
                let mime = image["mimeType"].as_str().ok_or("Saved photo is missing its format.")?;
                let data = image["dataUrl"].as_str().and_then(|s| s.strip_prefix(&format!("data:{mime};base64,")))
                    .ok_or("Saved photo is incomplete.")?;
                let bytes = STANDARD.decode(data).map_err(|_| "Saved photo is unreadable.")?;
                restored.push(self.upload_attachment_bytes(image["name"].as_str().unwrap_or("photo"), mime, bytes)?);
            }
            for file in &prompt.files {
                let file_id = file["id"].as_str().ok_or("Saved file is missing its identity.")?;
                let uploaded = self.stash_request("/api/prompt-stash/file",
                    json!({"action":"restore","promptId":prompt.id,"fileId":file_id}))?;
                restored.push(uploaded);
            }
            Ok(())
        })();
        if let Err(error) = result {
            for item in restored { let _ = self.discard_attachment(&item.id); }
            return Err(error);
        }
        Ok(restored)
    }
}
