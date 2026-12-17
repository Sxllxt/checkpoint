//! Logging com rotação automática em tempo de execução (`checkpoint.log` + `checkpoint.log.old`).
//!
//! Garante que a pasta `logs/` nunca ultrapasse ~10 MB (5 MB no arquivo ativo + 5 MB no `.old`),
//! mesmo se o aplicativo ficar aberto por dias/semanas na bandeja do sistema.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Tamanho máximo do arquivo de log ativo antes da rotação (5 MB).
pub const MAX_LOG_SIZE_BYTES: u64 = 5 * 1024 * 1024;

struct RotatingLogInner {
    log_path: PathBuf,
    old_path: PathBuf,
    max_bytes: u64,
    written_bytes: u64,
    file: Option<File>,
}

impl RotatingLogInner {
    fn open(log_path: PathBuf, max_bytes: u64) -> std::io::Result<Self> {
        if let Some(parent) = log_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let old_path = log_path.with_file_name(format!(
            "{}.old",
            log_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("checkpoint.log")
        ));

        // Rotação inicial se o arquivo já ultrapassou o teto antes da abertura
        if let Ok(meta) = std::fs::metadata(&log_path) {
            if meta.len() >= max_bytes {
                let _ = std::fs::remove_file(&old_path);
                let _ = std::fs::rename(&log_path, &old_path);
            }
        }

        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)?;
        let written_bytes = file.metadata().map(|m| m.len()).unwrap_or(0);

        Ok(Self {
            log_path,
            old_path,
            max_bytes: max_bytes.max(1),
            written_bytes,
            file: Some(file),
        })
    }

    fn rotate(&mut self) -> std::io::Result<()> {
        // Fecha o handle atual antes do rename (obrigatório no Windows)
        if let Some(mut f) = self.file.take() {
            let _ = f.flush();
        }
        let _ = std::fs::remove_file(&self.old_path);
        let _ = std::fs::rename(&self.log_path, &self.old_path);

        let new_file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&self.log_path)?;
        self.file = Some(new_file);
        self.written_bytes = 0;
        Ok(())
    }

    fn write_bytes(&mut self, buf: &[u8]) -> std::io::Result<()> {
        if self.written_bytes > 0
            && self.written_bytes.saturating_add(buf.len() as u64) > self.max_bytes
        {
            let _ = self.rotate();
        }
        if let Some(ref mut f) = self.file {
            f.write_all(buf)?;
            self.written_bytes = self.written_bytes.saturating_add(buf.len() as u64);
        }
        Ok(())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        if let Some(ref mut f) = self.file {
            f.flush()?;
        }
        Ok(())
    }
}

/// Writer compartilhado que grava em `checkpoint.log` com rotação automática em runtime
/// e espelha opcionalmente para `stdout`.
#[derive(Clone)]
pub struct TeeLogWriter {
    inner: Arc<Mutex<RotatingLogInner>>,
    mirror_stdout: bool,
}

impl TeeLogWriter {
    pub fn open(log_path: PathBuf, max_bytes: u64, mirror_stdout: bool) -> std::io::Result<Self> {
        let inner = RotatingLogInner::open(log_path, max_bytes)?;
        Ok(Self {
            inner: Arc::new(Mutex::new(inner)),
            mirror_stdout,
        })
    }
}

impl Write for TeeLogWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let _ = guard.write_bytes(buf);
        drop(guard);

        if self.mirror_stdout {
            let _ = std::io::stdout().write_all(buf);
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let _ = guard.flush();
        drop(guard);

        if self.mirror_stdout {
            let _ = std::io::stdout().flush();
        }
        Ok(())
    }
}

/// Inicializa o tracing gravando em `<config_dir>/logs/checkpoint.log`
/// com rotação automática em tempo de execução acima de 5 MB (teto ~10 MB) e espelhamento no console.
pub fn init_logging(config_dir: &Path, default_level: &str) {
    let env_filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new(default_level));

    let log_file_path = config_dir.join("logs").join("checkpoint.log");

    if let Ok(writer) = TeeLogWriter::open(log_file_path, MAX_LOG_SIZE_BYTES, true) {
        let _ = tracing_subscriber::fmt()
            .with_env_filter(env_filter)
            .with_ansi(false)
            .with_writer(move || writer.clone())
            .try_init();
    } else {
        let _ = tracing_subscriber::fmt()
            .with_env_filter(env_filter)
            .try_init();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn runtime_rotation_caps_logs_directory_under_double_limit() {
        let tmp = TempDir::new().unwrap();
        let logs_dir = tmp.path().join("logs");
        let log_path = logs_dir.join("checkpoint.log");
        let old_path = logs_dir.join("checkpoint.log.old");

        // Escreve ~13 MB em blocos de 64 KB com teto padrão de 5 MB (exercita múltiplas rotações)
        let mut writer = TeeLogWriter::open(log_path.clone(), MAX_LOG_SIZE_BYTES, false).unwrap();
        let chunk = vec![b'A'; 64 * 1024];
        for _ in 0..208 {
            writer.write_all(&chunk).unwrap();
        }
        writer.flush().unwrap();

        assert!(log_path.exists(), "checkpoint.log deve existir");
        assert!(
            old_path.exists(),
            "checkpoint.log.old deve existir após ultrapassar 5 MB"
        );

        let active_len = std::fs::metadata(&log_path).unwrap().len();
        let old_len = std::fs::metadata(&old_path).unwrap().len();
        assert!(
            active_len <= MAX_LOG_SIZE_BYTES,
            "checkpoint.log excedeu 5 MB: {}",
            active_len
        );
        assert!(
            old_len <= MAX_LOG_SIZE_BYTES,
            "checkpoint.log.old excedeu 5 MB: {}",
            old_len
        );
        assert!(
            active_len + old_len <= 2 * MAX_LOG_SIZE_BYTES,
            "Total da pasta logs/ excedeu 10 MB: {}",
            active_len + old_len
        );
    }
}
