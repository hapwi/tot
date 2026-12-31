//! Tot's packaged third-party filters. No web scripts, background worker or host access.
use anyhow::{Context, Result};
use browser_pane::extensions::StartupExtensionSpec;
use serde_json::json;
use std::{fs, path::Path};

pub(super) fn prepare(root: &Path, sites: &[String]) -> Result<StartupExtensionSpec> {
    let directory = root.join(identifier(sites));
    fs::create_dir_all(root)?;
    let manifest=json!({
        "manifest_version":3,"name":"Tot Content Filter","version":"1.0",
        "key":"MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAo5q73On1ehgmMYjR1eKzh+p8D4khWNvrFJk7S1Pe/MCXgEnA3fUgKdWJnBa+/NFfzBB3ZVtKtLNMZXwZNqV06TVPbfPEh9hYEkG2bbdwZhb2nH2raHPQo3cXoip1eHTYPJTusX3ysQICvX1mtbQz1ad3fqgnD3EdiDH77QhPoDTzdMrZCYJ8LF2fg1Ng9cQs9Afgv2MBhUbjSqGV1cmoMXc3BH0ay8En00MyG91D+nC2fLb6vog+rb9KcUKtAq8CMiP8PSlNAHO4KOlryRAQMnPvED80p0a191SO16B/jvNqoeT5r4cab9zBgqDmeO2qKlaqf9XlMOFD8xjvyT8MiQIDAQAB",
        "permissions":["declarativeNetRequest"],
        "declarative_net_request":{"rule_resources":[{"id":"tot","enabled":true,"path":"filters.json"}]}
    }).to_string();
    let mut rules = include_str!(concat!(env!("OUT_DIR"), "/block.json")).to_owned();
    if !sites.is_empty() {
        // Restrict an exception to a top-level document on the exact chosen host.
        rules.pop();
        for (i, site) in sites.iter().enumerate() {
            let allow = json!({"id":i+2,"priority":2,"action":{"type":"allowAllRequests"},
                "condition":{"regexFilter":format!(r"^https?://{}\.?[:/]", site.replace('.', r"\.").replace('[', r"\[").replace(']', r"\]")),"resourceTypes":["main_frame"]}});
            rules.push(',');
            rules.push_str(&allow.to_string());
        }
        rules.push(']');
    }
    // A hash of an existing mutable tree is not authority to execute it. Stage only the
    // two known files in a fresh directory before computing the engine's integrity digest.
    let staging = root.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&staging)?;
    let result = (|| {
        fs::write(staging.join("manifest.json"), manifest)?;
        fs::write(staging.join("filters.json"), rules)?;
        let mut spec =
            StartupExtensionSpec::packaged_rules(&staging).context("Invalid browser filter")?;
        let dest = directory.with_extension(&spec.digest);
        if !dest.exists() {
            fs::rename(&staging, &dest)?;
        }
        spec.directory = dest
            .to_str()
            .context("Invalid browser filter path")?
            .to_owned();
        Ok(spec)
    })();
    let _ = fs::remove_dir_all(staging);
    result
}

const ID: &str = "tot-domain-filter-v1-20261122";

fn identifier(sites: &[String]) -> String {
    use sha2::{Digest, Sha256};
    if sites.is_empty() { return ID.into() }
    use std::fmt::Write;
    let mut id = format!("{ID}-sites-v1-");
    for byte in Sha256::digest(sites.join("\n").as_bytes()) {
        let _ = write!(id, "{byte:02x}");
    }
    id
}
