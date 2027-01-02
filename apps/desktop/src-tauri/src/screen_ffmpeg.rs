//! Records a monitor of X11 with the `ffmpeg` of the system, for the desktops whose portal does not
//! share the screen. ffmpeg writes to its output and the app keeps the video in a private file that
//! has no name, so nothing is left behind however the app ends.

use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

const PROGRAM: &str = "ffmpeg";
/// The output of the system as a source. Without a name, PulseAudio would give the microphone.
const SYSTEM_SOUND: &str = "@DEFAULT_MONITOR@";
const FRAMES_PER_SECOND: &str = "30";
/// A capture that gives no image must fail at the start, not after a long recording.
const FIRST_IMAGE: Duration = Duration::from_secs(5);
const SOUND_PROBE: Duration = Duration::from_secs(2);
/// What ffmpeg gets to write its last images before it is killed.
const FINISH: Duration = Duration::from_secs(5);
const SPACE_CHECK: Duration = Duration::from_secs(1);
const POLL: Duration = Duration::from_millis(20);

/// Part of the X11 screen that a monitor shows, in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Answers whether there is still room to keep recording.
pub type HasRoom = Box<dyn Fn() -> bool + Send>;

fn command(program: &OsStr) -> Command {
    let mut command = Command::new(program);
    // The AppImage puts its own libraries first, and ffmpeg needs those of the system.
    if let (Some(app), Some(paths)) = (
        std::env::var_os("APPDIR"),
        std::env::var_os("LD_LIBRARY_PATH"),
    ) {
        match without_app_paths(&app, &paths) {
            Some(paths) => command.env("LD_LIBRARY_PATH", paths),
            None => command.env_remove("LD_LIBRARY_PATH"),
        };
    }
    command
}

fn without_app_paths(app: &OsStr, paths: &OsStr) -> Option<OsString> {
    let kept: Vec<PathBuf> = std::env::split_paths(paths)
        .filter(|path| !path.as_os_str().is_empty() && !path.starts_with(app))
        .collect();
    if kept.is_empty() {
        return None;
    }
    std::env::join_paths(kept).ok()
}

fn lists(program: &OsStr, list: &str, name: &str) -> bool {
    command(program)
        .args(["-hide_banner", list])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .is_ok_and(|output| {
            String::from_utf8_lossy(&output.stdout)
                .lines()
                .any(|line| line.split_whitespace().nth(1) == Some(name))
        })
}

/// Whether the installed ffmpeg can capture X11 and write H.264, which every webview plays.
pub fn is_available() -> bool {
    can_record(OsStr::new(PROGRAM))
}

fn can_record(program: &OsStr) -> bool {
    lists(program, "-devices", "x11grab") && lists(program, "-encoders", "libx264")
}

/// Whether the sound of the system can be recorded: it reads an instant of it and throws it away.
pub fn has_system_sound() -> bool {
    let mut probe = command(OsStr::new(PROGRAM));
    probe.args(["-nostdin", "-loglevel", "quiet", "-f", "pulse", "-i"]);
    probe.args([SYSTEM_SOUND, "-t", "0.2", "-f", "null", "-"]);
    succeeds_within(probe, SOUND_PROBE)
}

fn succeeds_within(mut command: Command, limit: Duration) -> bool {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let Ok(mut child) = command.spawn() else {
        return false;
    };
    finish(&mut child, limit)
}

/// Waits for the process and kills it when it takes too long. True when it ended well by itself.
fn finish(child: &mut Child, limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(POLL),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

fn capture_args(display: &str, area: Area, has_sound: bool) -> Vec<String> {
    let size = format!("{}x{}", area.width, area.height);
    let origin = format!("{display}+{},{}", area.x, area.y);
    let mut args: Vec<&str> = vec!["-hide_banner", "-loglevel", "error"];
    args.extend(["-thread_queue_size", "1024", "-f", "x11grab"]);
    args.extend(["-framerate", FRAMES_PER_SECOND, "-draw_mouse", "1"]);
    args.extend(["-video_size", &size, "-i", &origin]);
    if has_sound {
        args.extend(["-thread_queue_size", "1024", "-f", "pulse"]);
        args.extend(["-i", SYSTEM_SOUND, "-c:a", "aac", "-b:a", "160k"]);
    }
    // H.264 with this pixel format needs even sizes.
    args.extend(["-vf", "crop=trunc(iw/2)*2:trunc(ih/2)*2"]);
    args.extend(["-c:v", "libx264", "-preset", "veryfast"]);
    args.extend(["-pix_fmt", "yuv420p", "-g", FRAMES_PER_SECOND]);
    // In fragments, so that what is already written can be played if ffmpeg dies.
    args.extend(["-movflags", "+frag_keyframe+empty_moov+default_base_moof"]);
    args.extend(["-flush_packets", "1", "-f", "mp4", "pipe:1"]);
    args.into_iter().map(str::to_string).collect()
}

/// A file only this process can reach: its name is removed as soon as it exists.
fn nameless_file(dir: &Path) -> Result<File, String> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let sequence = NEXT.fetch_add(1, Ordering::Relaxed);
    let path = dir.join(format!("recording-{}-{sequence}", std::process::id()));
    let mut options = fs::OpenOptions::new();
    options.read(true).write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
        .open(&path)
        .and_then(|file| fs::remove_file(&path).map(|()| file))
        .map_err(|error| format!("no se pudo crear el archivo de la grabación: {error}"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Starting,
    Recording,
    Ended,
}

struct Progress {
    phase: Phase,
    child: Option<Child>,
    /// The user no longer wants it, maybe before ffmpeg has started.
    is_cancelled: bool,
}

struct Job {
    id: u64,
    progress: Mutex<Progress>,
    changed: Condvar,
    file: Mutex<File>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Job {
    fn set_phase(&self, phase: Phase) {
        lock(&self.progress).phase = phase;
        self.changed.notify_all();
    }

    /// The phase once it is no longer `phase`, or when the time is over.
    fn leaves(&self, phase: Phase, limit: Duration) -> Phase {
        let progress = lock(&self.progress);
        self.changed
            .wait_timeout_while(progress, limit, |progress| progress.phase == phase)
            .unwrap_or_else(PoisonError::into_inner)
            .0
            .phase
    }

    fn wait_end(&self) {
        let progress = lock(&self.progress);
        drop(
            self.changed
                .wait_while(progress, |progress| progress.phase != Phase::Ended)
                .unwrap_or_else(PoisonError::into_inner),
        );
    }

    fn ask_to_finish(&self) {
        if let Some(stdin) = lock(&self.progress)
            .child
            .as_mut()
            .and_then(|child| child.stdin.as_mut())
        {
            let _ = stdin.write_all(b"q").and_then(|()| stdin.flush());
        }
    }

    fn kill(&self) {
        if let Some(child) = lock(&self.progress).child.as_mut() {
            let _ = child.kill();
        }
    }

    fn cancel(&self) {
        lock(&self.progress).is_cancelled = true;
        self.kill();
    }

    /// Runs ffmpeg and keeps what it writes. The process belongs to this thread, which must outlive it.
    fn run(&self, mut command: Command, has_room: &HasRoom) {
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        end_with_this_thread(&mut command);
        let output = {
            let mut progress = lock(&self.progress);
            if progress.is_cancelled {
                None
            } else {
                match command.spawn() {
                    Ok(mut child) => {
                        let output = child.stdout.take();
                        progress.child = Some(child);
                        output
                    }
                    Err(error) => {
                        eprintln!("carpinote: {error}");
                        None
                    }
                }
            }
        };
        if let Some(output) = output {
            self.keep(output, has_room);
        }
        // Out of the lock: ffmpeg can need a moment to end after it closes its output.
        let child = lock(&self.progress).child.take();
        if let Some(mut child) = child {
            finish(&mut child, FINISH);
        }
        self.set_phase(Phase::Ended);
    }

    fn keep(&self, mut output: impl Read, has_room: &HasRoom) {
        let mut buffer = vec![0; 64 * 1024];
        let mut checked = Instant::now();
        loop {
            let read = match output.read(&mut buffer) {
                Ok(0) => return,
                Ok(read) => read,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => return self.kill(),
            };
            if lock(&self.file).write_all(&buffer[..read]).is_err() {
                return self.kill();
            }
            if lock(&self.progress).phase == Phase::Starting {
                self.set_phase(Phase::Recording);
            }
            if checked.elapsed() >= SPACE_CHECK {
                checked = Instant::now();
                if !has_room() {
                    self.ask_to_finish();
                }
            }
        }
    }
}

/// The system ends ffmpeg when the app disappears without saying goodbye.
fn end_with_this_thread(command: &mut Command) {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: prctl is async-signal-safe and only changes the process that is about to run ffmpeg.
        unsafe {
            command.pre_exec(|| {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL) == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = command;
}

/// The recording in progress. There is only one, as in the editor.
#[derive(Default)]
pub struct Recorder {
    current: Mutex<Option<Arc<Job>>>,
    next_id: AtomicU64,
}

impl Recorder {
    /// Starts to record and returns when there is an image.
    pub fn start(
        &self,
        dir: &Path,
        display: &str,
        area: Area,
        has_sound: bool,
        has_room: HasRoom,
    ) -> Result<u64, String> {
        let mut command = command(OsStr::new(PROGRAM));
        command.args(capture_args(display, area, has_sound));
        self.start_command(dir, command, has_room, FIRST_IMAGE)
    }

    fn start_command(
        &self,
        dir: &Path,
        command: Command,
        has_room: HasRoom,
        first_image: Duration,
    ) -> Result<u64, String> {
        let job = Arc::new(Job {
            id: self.next_id.fetch_add(1, Ordering::Relaxed) + 1,
            progress: Mutex::new(Progress {
                phase: Phase::Starting,
                child: None,
                is_cancelled: false,
            }),
            changed: Condvar::new(),
            file: Mutex::new(nameless_file(dir)?),
        });
        if let Some(previous) = lock(&self.current).replace(Arc::clone(&job)) {
            previous.cancel();
        }
        let worker = Arc::clone(&job);
        std::thread::Builder::new()
            .name("screen-recording".into())
            .spawn(move || worker.run(command, &has_room))
            .map_err(|error| format!("no se pudo iniciar ffmpeg: {error}"))?;
        let phase = job.leaves(Phase::Starting, first_image);
        let is_empty = lock(&job.file).metadata().map_or(true, |m| m.len() == 0);
        if phase == Phase::Starting || is_empty {
            self.cancel(job.id);
            return Err("ffmpeg no entregó ninguna imagen de la pantalla".into());
        }
        Ok(job.id)
    }

    fn job(&self, id: u64) -> Option<Arc<Job>> {
        lock(&self.current)
            .as_ref()
            .filter(|job| job.id == id)
            .cloned()
    }

    /// Returns when the recording ends, for any reason.
    pub fn wait(&self, id: u64) {
        if let Some(job) = self.job(id) {
            job.wait_end();
        }
    }

    /// Ends the recording and returns its video. It is only forgotten once it could be read.
    pub fn stop(
        &self,
        id: u64,
        fits_in_memory: impl Fn(u64) -> Result<(), String>,
    ) -> Result<Vec<u8>, String> {
        let job = self
            .job(id)
            .ok_or_else(|| "la grabación ya no existe".to_string())?;
        job.ask_to_finish();
        if job.leaves(Phase::Recording, FINISH) != Phase::Ended {
            job.kill();
            job.wait_end();
        }
        let bytes = {
            let mut file = lock(&job.file);
            let read_error = |error| format!("no se pudo leer la grabación: {error}");
            let size = file.metadata().map_err(read_error)?.len();
            fits_in_memory(size)?;
            let mut bytes = Vec::new();
            file.seek(SeekFrom::Start(0)).map_err(read_error)?;
            file.read_to_end(&mut bytes).map_err(read_error)?;
            bytes
        };
        self.forget(id);
        Ok(bytes)
    }

    fn forget(&self, id: u64) {
        let mut current = lock(&self.current);
        if current.as_ref().is_some_and(|job| job.id == id) {
            *current = None;
        }
    }

    pub fn cancel(&self, id: u64) {
        if let Some(job) = self.job(id) {
            job.cancel();
        }
        self.forget(id);
    }

    /// For the end of the app.
    pub fn cancel_all(&self) {
        if let Some(job) = lock(&self.current).take() {
            job.cancel();
        }
    }
}

#[cfg(target_os = "linux")]
#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    const AREA: Area = Area {
        x: 1920,
        y: 0,
        width: 1366,
        height: 767,
    };

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "carpinote-screen-{label}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn shell(script: &str) -> Command {
        let mut command = Command::new("sh");
        command.args(["-c", script]);
        command
    }

    fn start(recorder: &Recorder, dir: &Path, script: &str) -> Result<u64, String> {
        recorder.start_command(
            dir,
            shell(script),
            Box::new(|| true),
            Duration::from_millis(1500),
        )
    }

    fn value_after<'a>(args: &'a [String], key: &str) -> Vec<&'a str> {
        args.windows(2)
            .filter(|pair| pair[0] == key)
            .map(|pair| pair[1].as_str())
            .collect()
    }

    #[test]
    fn captures_only_the_area_of_the_monitor() {
        let args = capture_args(":0", AREA, false);
        assert_eq!(value_after(&args, "-video_size"), ["1366x767"]);
        assert_eq!(value_after(&args, "-i"), [":0+1920,0"]);
        assert_eq!(value_after(&args, "-f"), ["x11grab", "mp4"]);
        assert!(!args.iter().any(|arg| arg == "aac"));
    }

    #[test]
    fn sound_is_that_of_the_system_and_never_the_microphone() {
        let args = capture_args(":0", AREA, true);
        assert_eq!(value_after(&args, "-i"), [":0+1920,0", "@DEFAULT_MONITOR@"]);
        assert_eq!(value_after(&args, "-f"), ["x11grab", "pulse", "mp4"]);
    }

    #[test]
    fn ffmpeg_does_not_get_the_libraries_of_the_appimage() {
        let clean = |paths: &str| without_app_paths(OsStr::new("/tmp/.mount_a"), OsStr::new(paths));
        assert_eq!(
            clean("/tmp/.mount_a/usr/lib/:/opt/lib:"),
            Some("/opt/lib".into())
        );
        assert_eq!(clean("/tmp/.mount_a/usr/lib/:/tmp/.mount_a/lib"), None);
        assert_eq!(
            clean("/tmp/.mount_ab/lib"),
            Some("/tmp/.mount_ab/lib".into())
        );
    }

    #[test]
    fn needs_an_ffmpeg_that_captures_x11_and_writes_h264() {
        let dir = temp_dir("available");
        let fake = |name: &str, devices: &str, encoders: &str| {
            let path = dir.join(name);
            let script = format!(
                "#!/bin/sh\ncase \"$2\" in\n-devices) echo ' D  {devices}  text';;\n-encoders) echo ' V....D {encoders}  text';;\nesac\n"
            );
            fs::write(&path, script).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            path
        };
        assert!(can_record(fake("full", "x11grab", "libx264").as_os_str()));
        assert!(!can_record(fake("no-x11", "fbdev", "libx264").as_os_str()));
        assert!(!can_record(
            fake("no-h264", "x11grab", "libx264rgb").as_os_str()
        ));
        assert!(!can_record(dir.join("missing").as_os_str()));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_probe_that_hangs_or_fails_is_a_no() {
        assert!(succeeds_within(shell("exit 0"), SOUND_PROBE));
        assert!(!succeeds_within(shell("exit 1"), SOUND_PROBE));
        let started = Instant::now();
        assert!(!succeeds_within(
            shell("exec sleep 30"),
            Duration::from_millis(100)
        ));
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn stopping_asks_ffmpeg_to_finish_and_returns_all_it_wrote() {
        let dir = temp_dir("stop");
        let recorder = Recorder::default();
        let id = start(
            &recorder,
            &dir,
            "printf start; head -c 1 >/dev/null; printf ' end'",
        )
        .unwrap();
        assert_eq!(recorder.stop(id, |_| Ok(())).unwrap(), b"start end");
        assert!(
            recorder.stop(id, |_| Ok(())).is_err(),
            "it is already forgotten"
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_video_is_never_a_visible_file() {
        let dir = temp_dir("nameless");
        let recorder = Recorder::default();
        let id = start(&recorder, &dir, "printf video; exec cat >/dev/null").unwrap();
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        let mode = lock(&recorder.job(id).unwrap().file)
            .metadata()
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
        recorder.cancel(id);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn keeps_what_was_recorded_when_ffmpeg_dies() {
        let dir = temp_dir("dies");
        let recorder = Recorder::default();
        let id = start(&recorder, &dir, "printf video; kill -9 $$").unwrap();
        recorder.wait(id);
        assert_eq!(recorder.stop(id, |_| Ok(())).unwrap(), b"video");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_video_that_does_not_fit_in_memory_can_be_asked_for_again() {
        let dir = temp_dir("memory");
        let recorder = Recorder::default();
        let id = start(&recorder, &dir, "printf video; head -c 1 >/dev/null").unwrap();
        let full = recorder.stop(id, |size| Err(format!("{size}")));
        assert_eq!(full.unwrap_err(), "5");
        assert_eq!(recorder.stop(id, |_| Ok(())).unwrap(), b"video");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn without_an_image_it_fails_soon_and_leaves_nothing_running() {
        let dir = temp_dir("no-image");
        let recorder = Recorder::default();
        let started = Instant::now();
        assert!(start(&recorder, &dir, "exec sleep 30").is_err());
        assert!(start(&recorder, &dir, "exit 1").is_err());
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(lock(&recorder.current).is_none());
        let missing = Command::new(dir.join("missing"));
        assert!(recorder
            .start_command(&dir, missing, Box::new(|| true), FIRST_IMAGE)
            .is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cancelling_ends_the_process() {
        let dir = temp_dir("cancel");
        let recorder = Recorder::default();
        let first = start(&recorder, &dir, "printf a; exec sleep 30").unwrap();
        let job = recorder.job(first).unwrap();
        recorder.cancel(first);
        assert_eq!(
            job.leaves(Phase::Recording, Duration::from_secs(5)),
            Phase::Ended
        );

        let second = start(&recorder, &dir, "printf b; exec sleep 30").unwrap();
        let job = recorder.job(second).unwrap();
        recorder.cancel(first);
        assert!(
            recorder.job(second).is_some(),
            "an old id does not touch the new one"
        );
        recorder.cancel_all();
        assert_eq!(
            job.leaves(Phase::Recording, Duration::from_secs(5)),
            Phase::Ended
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn it_finishes_by_itself_when_the_disk_is_almost_full() {
        let dir = temp_dir("disk");
        let recorder = Recorder::default();
        // Writes until it is asked to finish, as ffmpeg does.
        let script = "(while :; do printf x; sleep 0.1; done) & writer=$!; head -c 1 >/dev/null; kill $writer; wait $writer 2>/dev/null; printf end";
        let id = recorder
            .start_command(&dir, shell(script), Box::new(|| false), FIRST_IMAGE)
            .unwrap();
        recorder.wait(id);
        assert!(recorder.stop(id, |_| Ok(())).unwrap().ends_with(b"end"));
        fs::remove_dir_all(dir).unwrap();
    }

    /// Records a real X11 screen. It needs Xvfb, ffmpeg and ffprobe, and says so when they are missing.
    #[test]
    fn records_a_real_screen() {
        let has = |program: &str, arg: &str| {
            Command::new(program)
                .arg(arg)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok()
        };
        if !is_available() || !has("ffprobe", "-version") || !has("Xvfb", "-help") {
            eprintln!("skipped: needs ffmpeg with x11grab and libx264, ffprobe and Xvfb");
            return;
        }
        let dir = temp_dir("real");
        let mut server = Command::new("Xvfb")
            .args(["-displayfd", "1", "-screen", "0", "801x601x24"])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut number = String::new();
        std::io::BufRead::read_line(
            &mut std::io::BufReader::new(server.stdout.take().unwrap()),
            &mut number,
        )
        .unwrap();
        let area = Area {
            x: 100,
            y: 50,
            width: 401,
            height: 301,
        };
        let recorder = Recorder::default();
        let display = format!(":{}", number.trim());
        let result = recorder
            .start(&dir, &display, area, false, Box::new(|| true))
            .and_then(|id| {
                std::thread::sleep(Duration::from_secs(2));
                recorder.stop(id, |_| Ok(()))
            });
        let _ = server.kill();
        let _ = server.wait();
        let video = dir.join("video.mp4");
        fs::write(&video, result.unwrap()).unwrap();
        let probe = Command::new("ffprobe")
            .args(["-v", "error", "-count_frames", "-show_entries"])
            .args(["stream=codec_name,width,height,nb_read_frames", "-of"])
            .args(["default=noprint_wrappers=1:nokey=1"])
            .arg(&video)
            .output()
            .unwrap();
        let text = String::from_utf8(probe.stdout).unwrap();
        let fields: Vec<&str> = text.lines().collect();
        assert_eq!(fields[..3], ["h264", "400", "300"], "{text}");
        assert!(fields[3].parse::<u32>().unwrap() >= 30, "{text}");
        assert!(
            probe.stderr.is_empty(),
            "{}",
            String::from_utf8_lossy(&probe.stderr)
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
