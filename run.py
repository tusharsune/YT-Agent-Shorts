import os
import socket
import uvicorn


def get_available_port(preferred_port: int = 8000) -> int:
    for port in [preferred_port, 8001, 8080, 8008, 5000]:
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.bind(("127.0.0.1", port))
                return port
        except OSError:
            continue
    return preferred_port


if __name__ == "__main__":
    env_port = os.environ.get("PORT", "").strip()
    is_prod = bool(
        os.environ.get("ENV", "").strip().lower() == "production"
        or os.environ.get("K_SERVICE")
        or os.environ.get("RENDER")
        or os.environ.get("FLY_APP_NAME")
        or os.environ.get("SPACE_ID")
    )
    host = os.environ.get("HOST", "0.0.0.0" if is_prod else "127.0.0.1").strip() or "127.0.0.1"
    try:
        port = int(env_port) if env_port else get_available_port(8000)
    except ValueError:
        port = get_available_port(8000)
    use_reload = (
        not is_prod
        and not bool(env_port)
        and host != "0.0.0.0"
        and os.environ.get("UVICORN_RELOAD", "1").strip().lower() not in ("0", "false", "no")
    )
    print("=" * 60)
    print(" YT Shorts — Automation Dashboard")
    print(f" Server: http://{host}:{port}")
    print("=" * 60)
    uvicorn.run(
        "app.main:app",
        host=host,
        port=port,
        reload=use_reload,
        proxy_headers=True,
        forwarded_allow_ips="*",
    )
