use wasm_bindgen::prelude::*;
use semalume::format::{
    apply_edits, format_document, format_on_type, format_range, FormattingModel,
};
use semalume::present::{
    render_docx, render_docx_xml, render_editor_tokens, render_latex, render_pdf,
    render_presentation_json, StyleContext,
};
use semalume::cst;
use semalume::semtokens;
use semalume::{serialize, AppearanceProfile, Lexicon, PositionEncoding, ThemeArtifact, Vocabulary};

fn load_style(
    theme_json: &str,
    vocabulary_json: &str,
    profile_json: Option<String>,
) -> Result<(ThemeArtifact, Vocabulary, Option<AppearanceProfile>), JsValue> {
    let theme = ThemeArtifact::from_json(theme_json).map_err(js_error)?;
    let vocabulary = Vocabulary::from_json(vocabulary_json).map_err(js_error)?;
    let profile = profile_json
        .map(|json| AppearanceProfile::from_json(&json))
        .transpose()
        .map_err(js_error)?;
    Ok((theme, vocabulary, profile))
}

fn js_error<E: Into<semalume::SemalumeError>>(error: E) -> JsValue {
    JsValue::from_str(&error.into().payload_json())
}

fn language_or_default(classification_json: &str, language: Option<String>) -> String {
    language.unwrap_or_else(|| {
        serde_json::from_str::<serde_json::Value>(classification_json)
            .ok()
            .and_then(|value| {
                value
                    .get("language")
                    .and_then(|item| item.as_str())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| "language".to_string())
    })
}

fn load_compiled_plan_json(
    lexicon: &mut Lexicon,
    json: &str,
) -> Result<(), semalume::SemalumeError> {
    let plan = semalume::compiled::CompiledPlan::from_json(json).map_err(|detail| {
        semalume::SemalumeError::InvalidManifest {
            kind: "semalume.compiled-plan".to_string(),
            detail,
        }
    })?;
    lexicon.register_compiled_plan(plan);
    Ok(())
}

#[wasm_bindgen]
pub struct Runtime {
    lexicon: Lexicon,
    language: String,
}

#[wasm_bindgen]
impl Runtime {
    #[wasm_bindgen(constructor)]
    pub fn new(
        grammar_json: &str,
        classification_json: &str,
        language: Option<String>,
        embedded_json: Option<String>,
        compiled_plan_json: Option<String>,
    ) -> Result<Runtime, JsValue> {
        let language = language_or_default(classification_json, language);
        let mut lexicon = Lexicon::new();
        lexicon
            .load_language_from_json(&language, grammar_json, classification_json)
            .map_err(js_error)?;
        if let Some(json) = compiled_plan_json {
            if !json.trim().is_empty() {
                load_compiled_plan_json(&mut lexicon, &json).map_err(js_error)?;
            }
        }
        if let Some(json) = embedded_json {
            if !json.trim().is_empty() {
                let entries: Vec<serde_json::Value> =
                    serde_json::from_str(&json).map_err(js_error)?;
                for entry in entries {
                    let lang = entry
                        .get("language")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or_default();
                    let grammar = entry
                        .get("grammar_json")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or_default();
                    let classification = entry
                        .get("classification_json")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or_default();
                    if !lang.is_empty() {
                        lexicon
                            .load_language_from_json(lang, grammar, classification)
                            .map_err(js_error)?;
                    }
                    if let Some(compiled) = entry
                        .get("compiled_plan_json")
                        .and_then(serde_json::Value::as_str)
                    {
                        if !compiled.trim().is_empty() {
                            load_compiled_plan_json(&mut lexicon, compiled).map_err(js_error)?;
                        }
                    }
                }
            }
        }
        Ok(Runtime { lexicon, language })
    }

    #[wasm_bindgen(js_name = tokenizeJson)]
    pub fn tokenize_json(&self, input: &str, entry: Option<String>) -> Result<String, JsValue> {
        let stream = self
            .lexicon
            .tokenize(&self.language, entry.as_deref(), input)
            .map_err(js_error)?;
        Ok(stream.canonical_json())
    }

    #[wasm_bindgen(js_name = precompile)]
    pub fn precompile(&self) -> u32 {
        self.lexicon.precompile() as u32
    }

    #[wasm_bindgen(js_name = tokenizeBatchJson)]
    pub fn tokenize_batch_json(
        &self,
        inputs: Vec<String>,
        entry: Option<String>,
    ) -> Result<Vec<String>, JsValue> {
        let requests: Vec<(&str, Option<&str>, &str)> = inputs
            .iter()
            .map(|input| (self.language.as_str(), entry.as_deref(), input.as_str()))
            .collect();
        self.lexicon
            .tokenize_batch(&requests)
            .into_iter()
            .map(|stream| stream.map(|stream| stream.canonical_json()).map_err(js_error))
            .collect()
    }

    #[wasm_bindgen(js_name = semanticStreamJson)]
    pub fn semantic_stream_json(&self, input: &str, entry: Option<String>) -> Result<String, JsValue> {
        let stream = self
            .lexicon
            .tokenize(&self.language, entry.as_deref(), input)
            .map_err(js_error)?;
        let loaded = self
            .lexicon
            .language(&self.language)
            .ok_or_else(|| {
                js_error(semalume::SemalumeError::UnknownLanguage {
                    language: self.language.clone(),
                })
            })?;
        Ok(semalume::semstream::semantic_stream_canonical_json(
            &stream,
            input,
            &loaded.classification,
            &loaded.grammar,
        ))
    }

    #[wasm_bindgen(js_name = renderHtml)]
    pub fn render_html(
        &self,
        input: &str,
        theme_json: &str,
        entry: Option<String>,
    ) -> Result<String, JsValue> {
        let theme = ThemeArtifact::from_json(theme_json).map_err(js_error)?;
        let stream = self
            .lexicon
            .tokenize(&self.language, entry.as_deref(), input)
            .map_err(js_error)?;
        Ok(serialize::render_html(&stream, input, &theme))
    }

    #[wasm_bindgen(js_name = presentJson)]
    pub fn present_json(
        &self,
        input: &str,
        theme_json: &str,
        vocabulary_json: &str,
        profile_json: Option<String>,
        entry: Option<String>,
    ) -> Result<String, JsValue> {
        let (theme, vocabulary, profile) = load_style(theme_json, vocabulary_json, profile_json)?;
        let stream = self
            .lexicon
            .tokenize(&self.language, entry.as_deref(), input)
            .map_err(js_error)?;
        let context = StyleContext {
            theme: &theme,
            vocabulary: &vocabulary,
            profile: profile.as_ref(),
        };
        Ok(render_presentation_json(&stream, input, &context))
    }

    #[wasm_bindgen(js_name = renderLatex)]
    pub fn render_latex(
        &self,
        input: &str,
        theme_json: &str,
        vocabulary_json: &str,
        profile_json: Option<String>,
        entry: Option<String>,
    ) -> Result<String, JsValue> {
        let (theme, vocabulary, profile) = load_style(theme_json, vocabulary_json, profile_json)?;
        let stream = self
            .lexicon
            .tokenize(&self.language, entry.as_deref(), input)
            .map_err(js_error)?;
        let context = StyleContext {
            theme: &theme,
            vocabulary: &vocabulary,
            profile: profile.as_ref(),
        };
        Ok(render_latex(&stream, input, &context))
    }

    #[wasm_bindgen(js_name = renderPdf)]
    pub fn render_pdf(
        &self,
        input: &str,
        theme_json: &str,
        vocabulary_json: &str,
        profile_json: Option<String>,
        entry: Option<String>,
    ) -> Result<Vec<u8>, JsValue> {
        let (theme, vocabulary, profile) = load_style(theme_json, vocabulary_json, profile_json)?;
        let stream = self
            .lexicon
            .tokenize(&self.language, entry.as_deref(), input)
            .map_err(js_error)?;
        let context = StyleContext {
            theme: &theme,
            vocabulary: &vocabulary,
            profile: profile.as_ref(),
        };
        Ok(render_pdf(&stream, input, &context))
    }

    #[wasm_bindgen(js_name = renderDocx)]
    pub fn render_docx(
        &self,
        input: &str,
        theme_json: &str,
        vocabulary_json: &str,
        profile_json: Option<String>,
        entry: Option<String>,
    ) -> Result<Vec<u8>, JsValue> {
        let (theme, vocabulary, profile) = load_style(theme_json, vocabulary_json, profile_json)?;
        let stream = self
            .lexicon
            .tokenize(&self.language, entry.as_deref(), input)
            .map_err(js_error)?;
        let context = StyleContext {
            theme: &theme,
            vocabulary: &vocabulary,
            profile: profile.as_ref(),
        };
        Ok(render_docx(&stream, input, &context))
    }

    #[wasm_bindgen(js_name = renderDocxXml)]
    pub fn render_docx_xml(
        &self,
        input: &str,
        theme_json: &str,
        vocabulary_json: &str,
        profile_json: Option<String>,
        entry: Option<String>,
    ) -> Result<String, JsValue> {
        let (theme, vocabulary, profile) = load_style(theme_json, vocabulary_json, profile_json)?;
        let stream = self
            .lexicon
            .tokenize(&self.language, entry.as_deref(), input)
            .map_err(js_error)?;
        let context = StyleContext {
            theme: &theme,
            vocabulary: &vocabulary,
            profile: profile.as_ref(),
        };
        Ok(render_docx_xml(&stream, input, &context))
    }

    #[wasm_bindgen(js_name = semanticTokensJson)]
    pub fn semantic_tokens_json(
        &self,
        input: &str,
        encoding: String,
        entry: Option<String>,
    ) -> Result<String, JsValue> {
        let encoding = PositionEncoding::parse(&encoding)
            .ok_or_else(|| {
                js_error(semalume::SemalumeError::UnsupportedEncoding {
                    encoding: encoding.clone(),
                })
            })?;
        let stream = self
            .lexicon
            .tokenize(&self.language, entry.as_deref(), input)
            .map_err(js_error)?;
        let data = semtokens::encode_full(&stream.tokens, input, encoding);
        let value = serde_json::json!({
            "kind": "semalume.semantic-tokens",
            "encoding": encoding.name(),
            "resultId": semtokens::result_id(&semalume::cst::text_hash(input), encoding),
            "legend": {
                "tokenTypes": semtokens::TOKEN_TYPES,
                "tokenModifiers": semtokens::TOKEN_MODIFIERS,
            },
            "data": data,
        });
        Ok(value.to_string())
    }

    #[wasm_bindgen(js_name = editorTokensJson)]
    pub fn editor_tokens_json(
        &self,
        input: &str,
        encoding: String,
        entry: Option<String>,
    ) -> Result<String, JsValue> {
        let encoding = PositionEncoding::parse(&encoding)
            .ok_or_else(|| {
                js_error(semalume::SemalumeError::UnsupportedEncoding {
                    encoding: encoding.clone(),
                })
            })?;
        let stream = self
            .lexicon
            .tokenize(&self.language, entry.as_deref(), input)
            .map_err(js_error)?;
        Ok(render_editor_tokens(&stream, input, encoding).to_string())
    }

    #[wasm_bindgen(js_name = formatJson)]
    #[allow(clippy::too_many_arguments)]
    pub fn format_json(
        &self,
        input: &str,
        model_json: Option<String>,
        mode: String,
        start: Option<u32>,
        end: Option<u32>,
        offset: Option<u32>,
        typed: Option<String>,
        entry: Option<String>,
    ) -> Result<String, JsValue> {
        let model = match model_json {
            Some(json) => FormattingModel::from_json(&json).map_err(|detail| {
                js_error(semalume::SemalumeError::InvalidManifest {
                    kind: "formatting".to_string(),
                    detail,
                })
            })?,
            None => FormattingModel::generic(&self.language),
        };
        let stream = self
            .lexicon
            .tokenize(&self.language, entry.as_deref(), input)
            .map_err(js_error)?;
        let edits = match mode.as_str() {
            "range" => format_range(
                &stream,
                input,
                &model,
                start.unwrap_or(0) as usize,
                end.unwrap_or(input.len() as u32) as usize,
            ),
            "on-type" => format_on_type(
                &stream,
                input,
                &model,
                offset.unwrap_or(0) as usize,
                typed.as_deref().unwrap_or(""),
            ),
            _ => format_document(&stream, input, &model),
        }
        .map_err(|detail| js_error(semalume::SemalumeError::InvalidEdit { detail }))?;
        let formatted = apply_edits(input, &edits);
        let value = serde_json::json!({
            "kind": "semalume.format-edits",
            "schema_version": "1.0.0",
            "language": self.language,
            "mode": mode,
            "edits": edits,
            "formatted": formatted,
        });
        Ok(value.to_string())
    }

    #[wasm_bindgen(js_name = cstJson)]
    pub fn cst_json(&self, input: &str, entry: Option<String>) -> Result<String, JsValue> {
        let stream = self
            .lexicon
            .tokenize(&self.language, entry.as_deref(), input)
            .map_err(js_error)?;
        let loaded = self
            .lexicon
            .language(&self.language)
            .ok_or_else(|| {
                js_error(semalume::SemalumeError::UnknownLanguage {
                    language: self.language.clone(),
                })
            })?;
        let entry_name = stream.entry.clone();
        let (shape, complete) = match loaded.grammar.artifact.parse_shape(&entry_name, input) {
            Ok(shape) => (Some(shape), true),
            Err(_) => match loaded.grammar.artifact.parse_shape_recovering(&entry_name, input) {
                Ok(envelope) => {
                    if envelope.get("ok").and_then(serde_json::Value::as_bool) == Some(true) {
                        (envelope.get("shape").cloned(), true)
                    } else {
                        (
                            envelope
                                .get("shape")
                                .cloned()
                                .or_else(|| envelope.get("partial").cloned()),
                            false,
                        )
                    }
                }
                Err(_) => (None, false),
            },
        };
        let tree = cst::build(
            &stream,
            input,
            shape.as_ref(),
            complete,
            Some(&loaded.classification),
        );
        Ok(tree.to_value().to_string())
    }

    #[wasm_bindgen(js_name = explainJson)]
    #[allow(clippy::too_many_arguments)]
    pub fn explain_json(
        &self,
        input: &str,
        offset: u32,
        theme_json: Option<String>,
        vocabulary_json: Option<String>,
        profile_json: Option<String>,
        entry: Option<String>,
    ) -> Result<String, JsValue> {
        let mut value = self
            .lexicon
            .explain(&self.language, entry.as_deref(), input, offset as usize)
            .map_err(js_error)?;
        if let (Some(theme_json), Some(vocabulary_json)) = (theme_json, vocabulary_json) {
            let (theme, vocabulary, profile) =
                load_style(&theme_json, &vocabulary_json, profile_json)?;
            let context = StyleContext {
                theme: &theme,
                vocabulary: &vocabulary,
                profile: profile.as_ref(),
            };
            if let Some(token) = value.get("token").filter(|token| !token.is_null()) {
                let role = token
                    .get("role")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("");
                let modifiers: Vec<String> = token
                    .get("modifiers")
                    .and_then(serde_json::Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|item| item.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                let style = context.resolve(role, &modifiers);
                if let Some(object) = value.as_object_mut() {
                    object.insert(
                        "style".to_string(),
                        semalume::present::resolved_style_value(&style),
                    );
                }
            }
        }
        Ok(value.to_string())
    }

    #[wasm_bindgen(js_name = renderAnsi)]
    pub fn render_ansi(
        &self,
        input: &str,
        theme_json: &str,
        vocabulary_json: &str,
        mode: &str,
        entry: Option<String>,
        profile_json: Option<String>,
    ) -> Result<String, JsValue> {
        let theme = ThemeArtifact::from_json(theme_json).map_err(js_error)?;
        let vocabulary = Vocabulary::from_json(vocabulary_json).map_err(js_error)?;
        let profile = profile_json
            .map(|json| AppearanceProfile::from_json(&json))
            .transpose()
            .map_err(js_error)?;
        let stream = self
            .lexicon
            .tokenize(&self.language, entry.as_deref(), input)
            .map_err(js_error)?;
        Ok(serialize::render_ansi(
            &stream,
            input,
            &theme,
            mode,
            &vocabulary,
            profile.as_ref(),
        ))
    }
}

#[wasm_bindgen]
pub struct StreamingTokenizer {
    inner: semalume::StreamingTokenizer,
}

#[wasm_bindgen]
impl StreamingTokenizer {
    #[wasm_bindgen(constructor)]
    pub fn new(
        grammar_json: &str,
        classification_json: &str,
        language: Option<String>,
        entry: Option<String>,
        uri: Option<String>,
    ) -> Result<StreamingTokenizer, JsValue> {
        let language = language_or_default(classification_json, language);
        let mut lexicon = Lexicon::new();
        lexicon
            .load_language_from_json(&language, grammar_json, classification_json)
            .map_err(js_error)?;
        let uri = uri.unwrap_or_else(|| format!("file:///stream.{language}"));
        Ok(StreamingTokenizer {
            inner: semalume::StreamingTokenizer::with_uri(
                lexicon,
                &language,
                entry.as_deref(),
                uri,
            ),
        })
    }

    #[wasm_bindgen(js_name = resumeJson)]
    pub fn resume_json(
        grammar_json: &str,
        classification_json: &str,
        language: Option<String>,
        checkpoint_json: &str,
    ) -> Result<StreamingTokenizer, JsValue> {
        let checkpoint = semalume::StreamerCheckpoint::from_json(checkpoint_json).map_err(js_error)?;
        let language = language.unwrap_or(checkpoint.language);
        let mut lexicon = Lexicon::new();
        lexicon
            .load_language_from_json(&language, grammar_json, classification_json)
            .map_err(js_error)?;
        Ok(StreamingTokenizer {
            inner: semalume::StreamingTokenizer::resume_json(lexicon, checkpoint_json)
                .map_err(js_error)?,
        })
    }

    #[wasm_bindgen(js_name = appendJson)]
    pub fn append_json(&mut self, chunk: &str) -> Result<String, JsValue> {
        let update = self.inner.append(chunk).map_err(js_error)?;
        serde_json::to_string(&update).map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = replaceJson)]
    pub fn replace_json(&mut self, text: &str) -> Result<String, JsValue> {
        let update = self.inner.replace(text).map_err(js_error)?;
        serde_json::to_string(&update).map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = replaceRangeJson)]
    pub fn replace_range_json(
        &mut self,
        start: u32,
        end: u32,
        text: &str,
    ) -> Result<String, JsValue> {
        let update = self
            .inner
            .replace_range(start as usize, end as usize, text)
            .map_err(js_error)?;
        serde_json::to_string(&update).map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = tokensJson)]
    pub fn tokens_json(&self) -> String {
        self.inner
            .tokens()
            .map(|stream| stream.canonical_json())
            .unwrap_or_else(|| "null".to_string())
    }

    #[wasm_bindgen(js_name = semanticTokensJson)]
    pub fn semantic_tokens_json(&self, encoding: Option<String>) -> Result<String, JsValue> {
        let name = encoding.as_deref().unwrap_or("utf-16");
        let encoding = PositionEncoding::parse(name).ok_or_else(|| {
            js_error(semalume::SemalumeError::UnsupportedEncoding {
                encoding: name.to_string(),
            })
        })?;
        let data = self.inner.semantic_tokens(encoding).map_err(js_error)?;
        Ok(serde_json::json!({
            "kind": "semalume.stream-semantic-tokens",
            "schema_version": "1.0.0",
            "encoding": encoding.name(),
            "data": data,
        })
        .to_string())
    }

    #[wasm_bindgen(js_name = stateJson)]
    pub fn state_json(&self) -> String {
        self.inner.state_value().to_string()
    }

    #[wasm_bindgen(js_name = checkpointJson)]
    pub fn checkpoint_json(&self) -> Result<String, JsValue> {
        self.inner.checkpoint().to_json().map_err(js_error)
    }

    pub fn cancel(&mut self) {
        self.inner.cancel();
    }

    #[wasm_bindgen(js_name = resetCancellation)]
    pub fn reset_cancellation(&mut self) {
        self.inner.reset_cancellation();
    }

    #[wasm_bindgen(js_name = isCancelled)]
    pub fn is_cancelled(&self) -> bool {
        self.inner.is_cancelled()
    }
}

#[wasm_bindgen(js_name = renderCss)]
pub fn render_css(
    theme_json: &str,
    vocabulary_json: &str,
    profile_json: Option<String>,
) -> Result<String, JsValue> {
    let theme = ThemeArtifact::from_json(theme_json).map_err(js_error)?;
    let vocabulary = Vocabulary::from_json(vocabulary_json).map_err(js_error)?;
    let profile = profile_json
        .map(|json| AppearanceProfile::from_json(&json))
        .transpose()
        .map_err(js_error)?;
    Ok(serialize::render_css(&theme, &vocabulary, profile.as_ref()))
}
