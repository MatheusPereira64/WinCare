// Exportar tabelas (análise de disco, busca, duplicados, comparação,
// histórico) em CSV, Excel (.xlsx), PDF, HTML ou texto, como
// exporter.cjs. (Electron)
//
// A tela manda só dados (título, colunas e linhas); o destino vem da janela
// "Salvar como" do Windows. O .xlsx é montado à mão (planilha simples com
// textos na própria célula), num ZIP sem compressão: o Office abre igual e não
// precisa de mais uma biblioteca. O PDF é a página HTML impressa pelo WebView2
// numa janela escondida (no Electron, o printToPDF de uma janela escondida).
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, WebviewUrl, WebviewWindowBuilder};

use crate::forgotten::now_ms;
use crate::i18n::{date_time, fmt_num, intl_locale, t, tf};

const MAX_ROWS: usize = 50_000;
const MAX_COLUMNS: usize = 20;
const MB: f64 = 1024.0 * 1024.0;
const GB: f64 = 1024.0 * MB;

/** Nome na janela "Salvar como" e extensão de cada formato. */
pub fn format_info(format: &str) -> Option<(String, &'static str)> {
    Some(match format {
        "csv" => (t("Planilha CSV"), "csv"),
        "xlsx" => (t("Pasta de trabalho do Excel"), "xlsx"),
        "pdf" => (t("Documento PDF"), "pdf"),
        "html" => (t("Página HTML"), "html"),
        "txt" => (t("Texto"), "txt"),
        _ => return None,
    })
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Text,
    Number,
    Bytes,
    Date,
}

pub struct Column {
    pub label: String,
    pub kind: Kind,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Cell {
    pub text: String,
    pub number: Option<f64>,
}

pub struct Table {
    pub title: String,
    pub cols: Vec<Column>,
    pub cells: Vec<Vec<Cell>>,
}

pub fn format_bytes(n: f64) -> String {
    if n >= GB {
        format!("{} GB", fmt_num(n / GB, 2))
    } else if n >= MB {
        format!("{} MB", fmt_num(n / MB, 1))
    } else if n >= 1024.0 {
        format!("{} KB", fmt_num((n / 1024.0).round(), 0))
    } else {
        format!("{} B", n as i64)
    }
}

fn number_of(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) if !s.trim().is_empty() => s.trim().parse().ok(),
        Value::Bool(b) => Some(*b as u8 as f64),
        Value::Null => Some(0.0),
        _ => None,
    }
    .filter(|n: &f64| n.is_finite())
}

fn text_of(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn clip(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

/** Tabela normalizada: colunas válidas, células como texto (e número para o Excel). */
pub fn normalize(payload: &Value) -> Table {
    let cols: Vec<(String, Column)> = payload["columns"]
        .as_array()
        .map(|a| a.as_slice())
        .unwrap_or_default()
        .iter()
        .take(MAX_COLUMNS)
        .filter_map(|c| {
            let key = text_of(&c["key"]);
            if key.is_empty() {
                return None;
            }
            let label = Some(text_of(&c["label"]))
                .filter(|l| !l.is_empty())
                .unwrap_or_else(|| key.clone());
            let kind = match c["type"].as_str() {
                Some("number") => Kind::Number,
                Some("bytes") => Kind::Bytes,
                Some("date") => Kind::Date,
                _ => Kind::Text,
            };
            Some((
                key,
                Column {
                    label: clip(&label, 80),
                    kind,
                },
            ))
        })
        .collect();
    let rows = payload["rows"]
        .as_array()
        .map(|a| a.as_slice())
        .unwrap_or_default();
    let cells = rows
        .iter()
        .take(MAX_ROWS)
        .map(|row| {
            cols.iter()
                .map(|(key, col)| {
                    let raw = row.get(key).unwrap_or(&Value::Null);
                    match col.kind {
                        Kind::Bytes => {
                            let n = number_of(raw).unwrap_or(0.0);
                            Cell {
                                text: format_bytes(n),
                                number: Some(n),
                            }
                        }
                        Kind::Number => match number_of(raw).filter(|_| !raw.is_null()) {
                            Some(n) => Cell {
                                text: fmt_num(n, 3),
                                number: Some(n),
                            },
                            None => Cell {
                                text: text_of(raw),
                                number: None,
                            },
                        },
                        Kind::Date => Cell {
                            text: number_of(raw)
                                .filter(|n| *n > 0.0)
                                .map(|n| date_time(n as u64))
                                .unwrap_or_default(),
                            number: None,
                        },
                        Kind::Text => Cell {
                            text: clip(&text_of(raw), 2000),
                            number: None,
                        },
                    }
                })
                .collect()
        })
        .collect();
    let title = Some(text_of(&payload["title"]))
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| t("Relatório WinCare"));
    Table {
        title: clip(&title, 120),
        cols: cols.into_iter().map(|(_, c)| c).collect(),
        cells,
    }
}

fn csv_cell(text: &str) -> String {
    if text.contains(['"', ';', '\n', '\r']) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text.to_string()
    }
}

/** ";" e BOM: o Excel em português abre direto nas colunas certas. */
pub fn to_csv(table: &Table) -> String {
    let mut lines = vec![table
        .cols
        .iter()
        .map(|c| csv_cell(&c.label))
        .collect::<Vec<_>>()
        .join(";")];
    for row in &table.cells {
        lines.push(
            row.iter()
                .map(|c| csv_cell(&c.text))
                .collect::<Vec<_>>()
                .join(";"),
        );
    }
    format!("\u{feff}{}\r\n", lines.join("\r\n"))
}

pub fn to_text(table: &Table, now: u64) -> String {
    let len = |s: &str| s.chars().count();
    let widths: Vec<usize> = table
        .cols
        .iter()
        .enumerate()
        .map(|(i, c)| {
            table
                .cells
                .iter()
                .map(|r| len(&r[i].text))
                .fold(len(&c.label), usize::max)
                .min(60)
        })
        .collect();
    let pad = |text: &str, i: usize| format!("{:<w$}", clip(text, widths[i]), w = widths[i]);
    let mut lines = vec![
        table.title.clone(),
        tf("Gerado em {date}", &[("date", date_time(now))]),
        String::new(),
        table
            .cols
            .iter()
            .enumerate()
            .map(|(i, c)| pad(&c.label, i))
            .collect::<Vec<_>>()
            .join("  "),
        widths
            .iter()
            .map(|w| "-".repeat(*w))
            .collect::<Vec<_>>()
            .join("  "),
    ];
    for row in &table.cells {
        lines.push(
            row.iter()
                .enumerate()
                .map(|(i, c)| pad(&c.text, i))
                .collect::<Vec<_>>()
                .join("  "),
        );
    }
    format!("{}\r\n", lines.join("\r\n"))
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub fn to_html(table: &Table, now: u64) -> String {
    let numeric: Vec<bool> = table
        .cols
        .iter()
        .map(|c| matches!(c.kind, Kind::Number | Kind::Bytes))
        .collect();
    let class = |i: usize| if numeric[i] { " class=\"n\"" } else { "" };
    let head: String = table
        .cols
        .iter()
        .enumerate()
        .map(|(i, c)| format!("<th{}>{}</th>", class(i), escape_html(&c.label)))
        .collect();
    let body = table
        .cells
        .iter()
        .map(|row| {
            let tds: String = row
                .iter()
                .enumerate()
                .map(|(i, c)| format!("<td{}>{}</td>", class(i), escape_html(&c.text)))
                .collect();
            format!("<tr>{tds}</tr>")
        })
        .collect::<Vec<_>>()
        .join("\n");
    let title = escape_html(&table.title);
    let generated = escape_html(&tf(
        "Gerado pelo WinCare em {date} · {count} linhas",
        &[
            ("date", date_time(now)),
            ("count", fmt_num(table.cells.len() as f64, 0)),
        ],
    ));
    format!(
        r#"<!doctype html>
<html lang="{lang}"><head><meta charset="utf-8"><title>{title}</title>
<style>
body{{font-family:"Segoe UI",system-ui,sans-serif;color:#1b2333;margin:32px}}
h1{{font-size:20px;margin:0 0 4px}}
p{{color:#5b6478;font-size:12px;margin:0 0 20px}}
table{{border-collapse:collapse;width:100%;font-size:12px}}
th{{background:#eef3ff;color:#1f3a8a;text-align:left;font-weight:600}}
th,td{{padding:6px 10px;border-bottom:1px solid #e3e8f2;vertical-align:top;word-break:break-word}}
tr:nth-child(even) td{{background:#f8faff}}
.n{{text-align:right;white-space:nowrap}}
</style></head><body>
<h1>{title}</h1>
<p>{generated}</p>
<table><thead><tr>{head}</tr></thead><tbody>
{body}
</tbody></table></body></html>"#,
        lang = intl_locale(),
    )
}

/* ------------------------------ .xlsx ------------------------------ */

pub fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in data {
        crc ^= byte as u32;
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                0xedb8_8320 ^ (crc >> 1)
            } else {
                crc >> 1
            };
        }
    }
    crc ^ 0xffff_ffff
}

/** ZIP mínimo sem compressão (método 0), suficiente para o Office abrir o pacote. */
pub fn build_zip(files: &[(&str, String)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, content) in files {
        let name = name.as_bytes();
        let data = content.as_bytes();
        let crc = crc32(data);
        let offset = out.len() as u32;
        let header = |sig: u32, central: bool| {
            let mut h = Vec::new();
            h.extend(sig.to_le_bytes());
            if central {
                h.extend(20u16.to_le_bytes()); // feito por
            }
            h.extend(20u16.to_le_bytes()); // versão necessária
            h.extend(0x0800u16.to_le_bytes()); // nomes em UTF-8
            h.extend(0u16.to_le_bytes()); // sem compressão
            h.extend(0u32.to_le_bytes()); // data/hora
            h.extend(crc.to_le_bytes());
            h.extend((data.len() as u32).to_le_bytes());
            h.extend((data.len() as u32).to_le_bytes());
            h.extend((name.len() as u16).to_le_bytes());
            h.extend(0u16.to_le_bytes()); // extra
            if central {
                h.extend([0u8; 12]); // comentário, disco, atributos
                h.extend(offset.to_le_bytes());
            }
            h
        };
        out.extend(header(0x0403_4b50, false));
        out.extend(name);
        out.extend(data);
        central.extend(header(0x0201_4b50, true));
        central.extend(name);
    }
    let central_offset = out.len() as u32;
    let central_size = central.len() as u32;
    out.extend(central);
    out.extend(0x0605_4b50u32.to_le_bytes());
    out.extend([0u8; 4]);
    out.extend((files.len() as u16).to_le_bytes());
    out.extend((files.len() as u16).to_le_bytes());
    out.extend(central_size.to_le_bytes());
    out.extend(central_offset.to_le_bytes());
    out.extend(0u16.to_le_bytes());
    out
}

fn xml_escape(text: &str) -> String {
    text.chars()
        .filter(|c| !matches!(*c as u32, 0..=8 | 0x0b | 0x0c | 0x0e..=0x1f))
        .collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn column_name(index: usize) -> String {
    let mut name = String::new();
    let mut n = index + 1;
    while n > 0 {
        name.insert(0, (b'A' + ((n - 1) % 26) as u8) as char);
        n = (n - 1) / 26;
    }
    name
}

enum XCell {
    Num(f64),
    Text(String),
}

pub fn to_xlsx(table: &Table) -> Vec<u8> {
    let row_xml = |cells: &[XCell], r: usize| {
        let inner: String = cells
            .iter()
            .enumerate()
            .map(|(i, cell)| {
                let reference = format!("{}{r}", column_name(i));
                match cell {
                    XCell::Num(n) => format!("<c r=\"{reference}\"><v>{n}</v></c>"),
                    XCell::Text(t) => format!(
                        "<c r=\"{reference}\" t=\"inlineStr\"{}><is><t xml:space=\"preserve\">{}</t></is></c>",
                        if r == 1 { " s=\"1\"" } else { "" },
                        xml_escape(t)
                    ),
                }
            })
            .collect();
        format!("<row r=\"{r}\">{inner}</row>")
    };
    // Bytes viram número em MB (dá para somar/ordenar no Excel).
    let header: Vec<XCell> = table
        .cols
        .iter()
        .map(|c| {
            XCell::Text(if c.kind == Kind::Bytes {
                format!("{} (MB)", c.label)
            } else {
                c.label.clone()
            })
        })
        .collect();
    let mut rows = vec![row_xml(&header, 1)];
    for (ri, row) in table.cells.iter().enumerate() {
        let values: Vec<XCell> = row
            .iter()
            .enumerate()
            .map(|(ci, cell)| match (table.cols[ci].kind, cell.number) {
                (Kind::Bytes, Some(n)) => XCell::Num((n / MB * 100.0).round() / 100.0),
                (Kind::Number, Some(n)) => XCell::Num(n),
                _ => XCell::Text(cell.text.clone()),
            })
            .collect();
        rows.push(row_xml(&values, ri + 2));
    }
    let widths: String = table
        .cols
        .iter()
        .enumerate()
        .map(|(i, c)| {
            format!(
                "<col min=\"{n}\" max=\"{n}\" width=\"{w}\" customWidth=\"1\"/>",
                n = i + 1,
                w = if c.kind == Kind::Text { 48 } else { 18 }
            )
        })
        .collect();
    let sheet: String = table
        .title
        .chars()
        .map(|c| if "\\/?*[]:".contains(c) { ' ' } else { c })
        .take(31)
        .collect();
    let sheet = xml_escape(if sheet.is_empty() { "WinCare" } else { &sheet });
    build_zip(&[
        ("[Content_Types].xml", r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>"#.into()),
        ("_rels/.rels", r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#.into()),
        ("xl/workbook.xml", format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="{sheet}" sheetId="1" r:id="rId1"/></sheets></workbook>"#)),
        ("xl/_rels/workbook.xml.rels", r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#.into()),
        ("xl/styles.xml", r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>"#.into()),
        ("xl/worksheets/sheet1.xml", format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>{widths}</cols><sheetData>{}</sheetData></worksheet>"#, rows.join(""))),
    ])
}

/* ------------------------------ PDF ------------------------------ */

/** Imprime a página HTML em PDF num WebView2 escondido (como o printToPDF do Electron). */
async fn to_pdf(app: &AppHandle, html: &str, landscape: bool, target: &Path) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment6, ICoreWebView2_7, COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE,
        COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
    };
    use webview2_com::{NavigationCompletedEventHandler, PrintToPdfCompletedHandler};
    use windows::core::{Interface, HSTRING};

    // A página vai para um arquivo temporário: a navegação fica com endereço
    // próprio, e o "about:blank" inicial da janela nunca é impresso no lugar.
    let page = std::env::temp_dir().join(format!("wincare-export-{}.html", now_ms()));
    std::fs::write(&page, html).map_err(|e| e.to_string())?;
    let url = tauri::Url::from_file_path(&page).map_err(|_| "url".to_string())?;
    let label = format!("pdf-export-{}", now_ms());
    let window = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::External("about:blank".parse().unwrap()),
    )
    .visible(false)
    .skip_taskbar(true)
    .build()
    .map_err(|e| e.to_string())?;
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    let target_text = target.to_string_lossy().into_owned();
    let wanted = url.to_string();
    let started = window.with_webview(move |webview| {
        let env = webview.environment();
        let run = || -> windows::core::Result<()> {
            // SAFETY: objetos COM do próprio WebView2, na thread da janela.
            unsafe {
                let core = webview.controller().CoreWebView2()?;
                // Só imprime: a página não precisa (nem deve) rodar scripts.
                core.Settings()?.SetIsScriptEnabled(false)?;
                let tx_done = tx.clone();
                let mut token = 0i64;
                core.add_NavigationCompleted(
                    &NavigationCompletedEventHandler::create(Box::new(move |sender, _| {
                        let Some(sender) = sender else { return Ok(()) };
                        let mut source = windows::core::PWSTR::null();
                        sender.Source(&mut source)?;
                        let current = webview2_com::take_pwstr(source);
                        if current != wanted {
                            return Ok(()); // o about:blank inicial
                        }
                        let settings = env
                            .cast::<ICoreWebView2Environment6>()?
                            .CreatePrintSettings()?;
                        settings.SetOrientation(if landscape {
                            COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE
                        } else {
                            COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT
                        })?;
                        settings.SetShouldPrintBackgrounds(true)?;
                        let tx = tx_done.clone();
                        sender.cast::<ICoreWebView2_7>()?.PrintToPdf(
                            &HSTRING::from(target_text.as_str()),
                            &settings,
                            &PrintToPdfCompletedHandler::create(Box::new(move |result, ok| {
                                let _ = tx.send(match result {
                                    Ok(()) if ok => Ok(()),
                                    _ => Err("PrintToPdf".into()),
                                });
                                Ok(())
                            })),
                        )?;
                        Ok(())
                    })),
                    &mut token,
                )?;
                core.Navigate(&HSTRING::from(wanted_url(&url)))?;
            }
            Ok(())
        };
        if let Err(e) = run() {
            let _ = tx.send(Err(e.message()));
        }
    });
    let result = match started {
        Ok(()) => tauri::async_runtime::spawn_blocking(move || {
            rx.recv_timeout(Duration::from_secs(60))
                .unwrap_or(Err("tempo esgotado".into()))
        })
        .await
        .unwrap_or(Err("falhou".into())),
        Err(e) => Err(e.to_string()),
    };
    let _ = window.destroy();
    let _ = std::fs::remove_file(&page);
    result
}

fn wanted_url(url: &tauri::Url) -> String {
    url.to_string()
}

/* ------------------------------ Salvar ------------------------------ */

pub fn safe_name(name: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for c in if name.is_empty() { "WinCare" } else { name }.chars() {
        if "\\/:*?\"<>|".contains(c) {
            if !last_dash {
                out.push('-');
            }
            last_dash = true;
        } else {
            out.push(c);
            last_dash = false;
        }
    }
    clip(&out, 80)
}

/** "AAAA-MM-DD" (UTC, como o toISOString do Electron). */
pub fn iso_day(ms: u64) -> String {
    let days = (ms / 86_400_000) as i64;
    // Algoritmo de dias civis (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

/**
 * Onde salvar: a janela "Salvar como". WINCARE_TEST_SAVE_DIR é só para o teste
 * automático (vem do ambiente de quem abriu o exe, nunca da tela).
 */
pub fn choose_target(
    title: &str,
    default_name: &str,
    filters: &[(String, String)],
    owner: Option<isize>,
) -> Option<PathBuf> {
    match std::env::var_os("WINCARE_TEST_SAVE_DIR") {
        Some(dir) if !dir.is_empty() => Some(PathBuf::from(dir).join(default_name)),
        _ => crate::winshell::pick_save_file(title, default_name, filters, owner),
    }
}

/** Garante a extensão do formato (o usuário pode ter apagado). */
pub fn with_extension(path: PathBuf, ext: &str) -> PathBuf {
    let same = path
        .extension()
        .is_some_and(|e| e.to_string_lossy().eq_ignore_ascii_case(ext));
    if same {
        path
    } else {
        let mut text = path.into_os_string();
        text.push(format!(".{ext}"));
        PathBuf::from(text)
    }
}

/** Exporta a tabela no formato pedido, no arquivo escolhido na janela "Salvar como". */
pub async fn export_table(app: &AppHandle, payload: Value, owner: Option<isize>) -> Value {
    let format = payload["format"]
        .as_str()
        .filter(|f| format_info(f).is_some())
        .unwrap_or("csv")
        .to_string();
    let table = normalize(&payload);
    if table.cols.is_empty() {
        return json!({ "ok": false, "reason": t("Nada para exportar.") });
    }
    let (name, ext) = format_info(&format).unwrap();
    let base = safe_name(
        &Some(text_of(&payload["fileName"]))
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| table.title.clone()),
    );
    let default_name = format!("{base}-{}.{ext}", iso_day(now_ms()));
    let filters = vec![(name, ext.to_string())];
    let title = t("Exportar resultado");
    let picked = tauri::async_runtime::spawn_blocking(move || {
        choose_target(&title, &default_name, &filters, owner)
    })
    .await
    .ok()
    .flatten();
    let Some(picked) = picked else {
        return json!({ "ok": false, "reason": "cancelled" });
    };
    let target = with_extension(picked, ext);
    let now = now_ms();
    let written = match format.as_str() {
        "pdf" => to_pdf(app, &to_html(&table, now), table.cols.len() > 4, &target).await,
        other => {
            let bytes = match other {
                "txt" => to_text(&table, now).into_bytes(),
                "html" => to_html(&table, now).into_bytes(),
                "xlsx" => to_xlsx(&table),
                _ => to_csv(&table).into_bytes(),
            };
            std::fs::write(&target, bytes).map_err(|e| e.to_string())
        }
    };
    match written {
        Ok(()) => json!({ "ok": true, "path": target, "rows": table.cells.len() }),
        Err(e) => {
            crate::log::error("export", format!("{format}: {e}"));
            json!({ "ok": false, "reason": t("Falha ao salvar arquivo.") })
        }
    }
}

/**
 * Relatório em PDF montado pela tela (histórico): a página HTML vira PDF no
 * WebView2 escondido, com cabeçalho, rodapé e numeração definidos no próprio
 * CSS (@page). O arquivo vai para onde a pessoa escolher em "Salvar como".
 */
pub async fn save_report_pdf(
    app: &AppHandle,
    html: &str,
    default_name: &str,
    title: &str,
    owner: Option<isize>,
) -> Value {
    if html.trim().is_empty() || html.len() > 20 * 1024 * 1024 {
        return json!({ "ok": false, "reason": t("Nada para exportar.") });
    }
    let name = safe_name(if default_name.trim().is_empty() {
        "WinCare-relatorio.pdf"
    } else {
        default_name
    });
    let title = if title.is_empty() {
        t("Salvar relatório WinCare")
    } else {
        clip(title, 120)
    };
    let filters = vec![(t("Documento PDF"), "pdf".to_string())];
    let picked =
        tauri::async_runtime::spawn_blocking(move || choose_target(&title, &name, &filters, owner))
            .await
            .ok()
            .flatten();
    let Some(picked) = picked else {
        return json!({ "ok": false, "reason": "cancelled" });
    };
    let target = with_extension(picked, "pdf");
    match to_pdf(app, html, false, &target).await {
        Ok(()) => json!({ "ok": true, "path": target }),
        Err(e) => {
            crate::log::error("export", format!("relatório pdf: {e}"));
            json!({ "ok": false, "reason": t("Falha ao salvar arquivo.") })
        }
    }
}

/** Filtros da janela "Salvar como" de um arquivo de texto (relatórios, histórico). */
fn text_filters(ext: &str) -> Vec<(String, String)> {
    let first = match ext {
        "csv" => (t("Planilha CSV"), "csv"),
        "json" => ("JSON".to_string(), "json"),
        _ => (t("Texto"), "txt"),
    };
    vec![
        (first.0, first.1.to_string()),
        (t("Todos"), "*".to_string()),
    ]
}

/** "Salvar como" de um texto gerado pela tela (relatório, histórico em CSV/JSON). */
pub fn save_text_file(
    content: &str,
    default_name: &str,
    title: &str,
    owner: Option<isize>,
) -> Value {
    let name = if default_name.trim().is_empty() {
        format!("WinCare-relatorio-{}.txt", iso_day(now_ms()))
    } else {
        safe_name(default_name)
    };
    let ext = Path::new(&name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let title = if title.is_empty() {
        t("Salvar relatório WinCare")
    } else {
        clip(title, 120)
    };
    let Some(path) = choose_target(&title, &name, &text_filters(&ext), owner) else {
        return json!({ "ok": false, "reason": "cancelled" });
    };
    match std::fs::write(&path, content) {
        Ok(()) => json!({ "ok": true, "path": path }),
        Err(e) => {
            crate::log::error("export", format!("texto: {e}"));
            json!({ "ok": false, "reason": t("Falha ao salvar arquivo.") })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table() -> Table {
        normalize(&json!({
            "title": "Arquivos grandes",
            "columns": [
                { "key": "name", "label": "Nome" },
                { "key": "size", "label": "Tamanho", "type": "bytes" },
                { "key": "count", "label": "Qtd", "type": "number" },
                { "key": "when", "label": "Quando", "type": "date" },
                { "label": "sem chave" },
            ],
            "rows": [
                { "name": "vídeo; \"final\".mp4", "size": 1610612736u64, "count": 1234.5, "when": 0 },
                { "name": "a<b>&c", "size": 512, "count": "x" },
            ],
        }))
    }

    #[test]
    fn tabela_csv_texto_e_html() {
        let t = table();
        assert_eq!(t.cols.len(), 4);
        assert_eq!(t.cells[0][1].text, "1,5 GB");
        assert_eq!(
            t.cells[0][2],
            Cell {
                text: "1.234,5".into(),
                number: Some(1234.5)
            }
        );
        assert_eq!(t.cells[0][3].text, "");
        assert_eq!(t.cells[1][1].text, "512 B");
        assert_eq!(
            t.cells[1][2],
            Cell {
                text: "x".into(),
                number: None
            }
        );
        let csv = to_csv(&t);
        assert!(csv.starts_with("\u{feff}Nome;Tamanho;Qtd;Quando\r\n"));
        assert!(csv.contains("\"vídeo; \"\"final\"\".mp4\";1,5 GB;1.234,5;\r\n"));
        let text = to_text(&t, 0);
        assert!(text
            .lines()
            .nth(3)
            .unwrap()
            .starts_with(&format!("{:<18}  Tamanho", "Nome")));
        let html = to_html(&t, 0);
        assert!(html.contains("<td>a&lt;b&gt;&amp;c</td><td class=\"n\">512 B</td>"));
        assert!(html.contains("<html lang=\"pt-BR\">"));
        assert_eq!(format_bytes(3.0 * 1024.0 * 1024.0), "3 MB");
        assert_eq!(format_bytes(2048.0), "2 KB");
    }

    #[test]
    fn planilha_excel_e_zip() {
        assert_eq!(crc32(b"123456789"), 0xcbf4_3926);
        assert_eq!(column_name(0), "A");
        assert_eq!(column_name(26), "AA");
        let zip = to_xlsx(&table());
        assert_eq!(&zip[..4], b"PK\x03\x04");
        let text = String::from_utf8_lossy(&zip);
        assert!(text.contains("<c r=\"B1\" t=\"inlineStr\" s=\"1\"><is><t xml:space=\"preserve\">Tamanho (MB)</t></is></c>"));
        assert!(text.contains("<c r=\"B2\"><v>1536</v></c><c r=\"C2\"><v>1234.5</v></c>"));
        assert!(text.contains("<sheet name=\"Arquivos grandes\""));
        // Fim do ZIP: 6 arquivos e o diretório central logo antes.
        let end = &zip[zip.len() - 22..];
        assert_eq!(&end[..4], &0x0605_4b50u32.to_le_bytes());
        assert_eq!(u16::from_le_bytes([end[10], end[11]]), 6);
    }

    #[test]
    fn nomes_e_datas() {
        assert_eq!(safe_name("a/b:c*?d"), "a-b-c-d");
        assert_eq!(safe_name(""), "WinCare");
        assert_eq!(iso_day(0), "1970-01-01");
        assert_eq!(iso_day(1_796_774_400_000), "2026-12-09");
        assert_eq!(
            with_extension(PathBuf::from("C:\\x\\rel"), "csv"),
            PathBuf::from("C:\\x\\rel.csv")
        );
        assert_eq!(
            with_extension(PathBuf::from("C:\\x\\rel.CSV"), "csv"),
            PathBuf::from("C:\\x\\rel.CSV")
        );
    }
}
