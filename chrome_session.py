from __future__ import annotations

import json
import os
import shlex
import socket
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional
from urllib.error import URLError
from urllib.request import urlopen

from playwright.sync_api import Browser, BrowserContext, Page, Playwright, sync_playwright

from config import (
  CHROME_BINARY,
  CHROME_CDP_URL,
  CHROME_DEBUG_PORT,
  CHROME_DEBUG_USER_DATA_DIR,
  CHROME_PROFILE_DIR,
  CHROME_PROFILE_NAME,
)


@dataclass
class ChromeConnection:
  playwright: Playwright
  browser: Browser
  context: BrowserContext
  page: Page
  attached_via_cdp: bool = True


def port_is_open(host: str, port: int) -> bool:
  with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
    sock.settimeout(0.5)
    return sock.connect_ex((host, port)) == 0


def cdp_version_payload() -> Optional[dict]:
  try:
    with urlopen(f"{CHROME_CDP_URL}/json/version", timeout=1.0) as response:
      return json.loads(response.read().decode("utf-8"))
  except (URLError, TimeoutError, ValueError):
    return None


def chrome_launch_command() -> list[str]:
  return [
    "open",
    "-na",
    "Google Chrome",
    "--args",
    f"--remote-debugging-port={CHROME_DEBUG_PORT}",
    f"--user-data-dir={CHROME_DEBUG_USER_DATA_DIR}",
    f"--profile-directory={CHROME_PROFILE_NAME}",
    "--no-first-run",
    "--no-default-browser-check",
  ]


def chrome_launch_command_string() -> str:
  return " ".join(shlex.quote(part) for part in chrome_launch_command())


def chrome_running() -> bool:
  result = subprocess.run(
    ["pgrep", "-x", "Google Chrome"],
    stdout=subprocess.DEVNULL,
    stderr=subprocess.DEVNULL,
  )
  return result.returncode == 0


def using_default_data_dir() -> bool:
  configured = os.path.abspath(CHROME_DEBUG_USER_DATA_DIR)
  default = os.path.abspath(CHROME_PROFILE_DIR)
  return configured == default


def force_quit_chrome() -> str:
  subprocess.run(
    ["osascript", "-e", 'tell application "Google Chrome" to quit'],
    stdout=subprocess.DEVNULL,
    stderr=subprocess.DEVNULL,
  )
  time.sleep(1)
  subprocess.run(
    ["pkill", "-f", "Google Chrome"],
    stdout=subprocess.DEVNULL,
    stderr=subprocess.DEVNULL,
  )
  time.sleep(1)
  if chrome_running():
    return "Chrome is still running after quit attempts. Close it manually, then try again."
  return "Chrome has been fully stopped."


def test_cdp() -> str:
  payload = cdp_version_payload()
  if payload:
    return f"CDP reachable at {CHROME_CDP_URL} via {payload.get('Browser', 'Chrome')}."
  return f"CDP is not reachable at {CHROME_CDP_URL}."


def launch_debuggable_chrome() -> None:
  chrome_binary = Path(CHROME_BINARY)
  if not chrome_binary.exists():
    raise RuntimeError(
      f"Chrome binary was not found at {CHROME_BINARY}. Update CHROME_BINARY in .env to your Chrome executable."
    )

  Path(CHROME_DEBUG_USER_DATA_DIR).mkdir(parents=True, exist_ok=True)
  subprocess.Popen(chrome_launch_command(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def ensure_debuggable_chrome(timeout_seconds: int = 15) -> dict:
  version = cdp_version_payload()
  if version:
    return version

  if using_default_data_dir() and chrome_running():
    raise RuntimeError(
      "Chrome is already running and CHROME_DEBUG_USER_DATA_DIR points at the default Chrome profile directory. "
      "Current Chrome versions block remote debugging against the default profile. Set CHROME_DEBUG_USER_DATA_DIR to a "
      "non-default directory, then relaunch debug Chrome.\n"
      f"Current launch command:\n{chrome_launch_command_string()}"
    )

  launch_debuggable_chrome()
  deadline = time.time() + timeout_seconds
  while time.time() < deadline:
    version = cdp_version_payload()
    if version:
      return version
    time.sleep(0.5)

  raise RuntimeError(
    "Chrome did not expose a CDP endpoint after launch. Fully quit Chrome with Cmd+Q and start it manually with:\n"
    f"{chrome_launch_command_string()}"
  )


def connect_to_chrome() -> ChromeConnection:
  ensure_debuggable_chrome()
  playwright = sync_playwright().start()
  browser = playwright.chromium.connect_over_cdp(CHROME_CDP_URL)
  contexts = browser.contexts
  if not contexts:
    raise RuntimeError("Connected to Chrome CDP but no browser context was available.")
  context = contexts[0]
  pages = context.pages
  page = pages[0] if pages else context.new_page()
  return ChromeConnection(playwright=playwright, browser=browser, context=context, page=page)


def ensure_instagram_login(page: Page, timeout_seconds: int = 300) -> None:
  page.goto("https://www.instagram.com/", wait_until="domcontentloaded")
  time.sleep(2)
  if "accounts/login" not in page.url:
    return

  print("Instagram login is required. Finish logging in within the opened Chrome window.")
  deadline = time.time() + timeout_seconds
  while time.time() < deadline:
    page.goto("https://www.instagram.com/", wait_until="domcontentloaded")
    time.sleep(2)
    if "accounts/login" not in page.url:
      return
  raise RuntimeError("Timed out waiting for Instagram login to complete in Chrome.")


def close_connection(connection: ChromeConnection) -> None:
  try:
    connection.playwright.stop()
  except Exception:
    pass
