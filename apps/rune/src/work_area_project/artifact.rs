/// A trusted WebView document holding the artifact in an opaque-origin sandbox.
pub(crate) struct ProjectArtifact {
    pub title: String,
    pub html: String,
}

impl ProjectArtifact {
    pub fn new(title: String, document: &str) -> Self {
        // Fetching HTML ourselves loses the host's response CSP. Reapply its resource
        // restrictions before any artifact markup and enforce the sandbox with an iframe
        // attribute (the CSP sandbox directive is not available in a meta tag).
        const POLICY: &str = "default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: https:; font-src data: https:; connect-src 'none'; form-action 'none'; base-uri 'none'";
        let mut html = String::with_capacity(document.len() + 1024);
        // srcdoc inherits the parent's CSP, so the shell must also permit the
        // resource types that the host allows inside the sandbox.
        html.push_str(&format!(r#"<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="{POLICY}; frame-src about:"><title>"#));
        escape_html(&title, &mut html);
        html.push_str(r#"</title><style>html,body{margin:0;width:100%;height:100%;color-scheme:light dark}iframe{display:block;border:0;width:100%;height:100%}</style><iframe title="Project artifact" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc=""#);
        escape_html(
            &format!(
                r#"<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="{POLICY}">"#
            ),
            &mut html,
        );
        escape_html(document, &mut html);
        html.push_str(r#""></iframe>"#);
        Self { title, html }
    }
}

fn escape_html(text: &str, out: &mut String) {
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_parity_artifact_shell_keeps_generated_html_inside_the_sandbox() {
        let artifact = ProjectArtifact::new(
            "</title><script>bad()</script>".into(),
            "\"><iframe sandbox='allow-same-origin'><script>parent.bad()</script>&quot;",
        );
        assert!(artifact.html.contains("sandbox=\"allow-scripts\""));
        assert_eq!(artifact.html.matches("<iframe").count(), 1);
        assert!(!artifact.html.contains("<script>"));
        assert!(artifact.html.contains("connect-src 'none'"));
        assert!(artifact.html.contains("&quot;&gt;&lt;iframe"));
        assert!(artifact.html.contains("&amp;quot;"));
    }
}
