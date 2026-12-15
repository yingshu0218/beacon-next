// Windows 单用户安装包，内置完整运行时，无联网脚本。
package main

import (
	"archive/zip"
	"bytes"
	_ "embed"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"
)

//go:embed client.zip
var data []byte

func text(s string) *uint16 { a, _ := syscall.UTF16PtrFromString(s); return a }
func message(s string, kind uintptr) uintptr {
	r, _, _ := syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(text(s))), uintptr(unsafe.Pointer(text("Beacon"))), kind)
	return r
}
func install() error {
	base, err := os.UserCacheDir()
	if err != nil {
		return err
	}
	parent := filepath.Join(base, "Programs", "Beacon")
	if err = os.MkdirAll(parent, 0755); err != nil {
		return err
	}
	dir, err := os.MkdirTemp(parent, "desktop-")
	if err != nil {
		return err
	}
	zipFile, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return err
	}
	for _, file := range zipFile.File {
		if !filepath.IsLocal(file.Name) {
			return fmt.Errorf("无效安装文件")
		}
		path := filepath.Join(dir, file.Name)
		if file.FileInfo().IsDir() {
			if err = os.MkdirAll(path, 0755); err != nil {
				return err
			}
			continue
		}
		if err = os.MkdirAll(filepath.Dir(path), 0755); err != nil {
			return err
		}
		src, err := file.Open()
		if err != nil {
			return err
		}
		dst, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
		if err != nil {
			src.Close()
			return err
		}
		_, err = io.Copy(dst, src)
		dst.Close()
		src.Close()
		if err != nil {
			return err
		}
	}
	exe := filepath.Join(dir, "Beacon.exe")
	ps := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	script := "$w=New-Object -ComObject WScript.Shell; foreach ($folder in @('Desktop','Programs')) { $link=$w.CreateShortcut((Join-Path $w.SpecialFolders.Item($folder) 'Beacon.lnk')); $link.TargetPath=$env:BEACON_EXE; $link.WorkingDirectory=Split-Path $env:BEACON_EXE; $link.Save() }"
	link := exec.Command(ps, "-NoProfile", "-NonInteractive", "-Command", script)
	link.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	link.Env = append(os.Environ(), "BEACON_EXE="+exe)
	if link.Run() != nil {
		message("安装成功。快捷方式创建失败，可直接打开 "+exe, 64)
	}
	cmd := exec.Command(exe)
	cmd.Dir = dir
	return cmd.Start()
}
func main() {
	if message("将 Beacon 安装到当前用户目录，并建立桌面和开始菜单快捷方式？", 36) != 6 {
		return
	}
	if err := install(); err != nil {
		message("安装未完成。"+err.Error(), 16)
	}
}
