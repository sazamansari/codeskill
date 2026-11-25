#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "windows")]
fn show_startup_error(message: &str) -> ! {
    use windows::core::{w, PCWSTR};
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};

    let message: Vec<u16> = message.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        MessageBoxW(
            None,
            PCWSTR(message.as_ptr()),
            w!("CodeSkill LockDown could not start"),
            MB_OK | MB_ICONERROR,
        );
    }
    std::process::exit(1);
}

fn main() {
    #[cfg(target_os = "windows")]
    if tauri::webview_version().is_err() {
        show_startup_error(
            "Install or repair the Microsoft Edge WebView2 Runtime, then reopen CodeSkill LockDown.",
        );
    }

    #[cfg(all(target_os = "macos", not(debug_assertions)))]
    unsafe {
        // PT_DENY_ATTACH = 31 on Darwin/macOS kernel
        libc::ptrace(31, 0, std::ptr::null_mut::<libc::c_char>(), 0);
    }

    if let Err(error) = codeskill_lockdown_lib::run() {
        #[cfg(target_os = "windows")]
        show_startup_error(&format!(
            "Reinstall CodeSkill LockDown using the latest installer. If it still will not open, share this error with your assessment administrator.\n\n{error}",
        ));

        #[cfg(not(target_os = "windows"))]
        panic!("Could not start CodeSkill LockDown: {error}");
    }
}
