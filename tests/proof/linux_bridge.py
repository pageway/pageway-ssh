#!/usr/bin/env python3
import asyncio
import argparse
import json
import mimetypes
from pathlib import Path
from urllib.parse import urlsplit
from websockets.asyncio.server import serve
from websockets.datastructures import Headers
from websockets.http11 import Response

ROOT = Path(__file__).resolve().parent
METRICS = {"connections": 0, "bytes_to_ssh": 0, "bytes_from_ssh": 0}


def response(status, body, content_type="text/plain; charset=utf-8"):
    return Response(status, "OK" if status == 200 else "Not Found", Headers({"Content-Type": content_type, "Content-Length": str(len(body))}), body)


async def http_request(connection, request):
    pathname = urlsplit(request.path).path
    if pathname == "/ssh":
        return None
    if pathname == "/metrics":
        return response(200, json.dumps(METRICS).encode(), "application/json")
    filename = (ROOT / ("index.html" if pathname == "/" else pathname.lstrip("/"))).resolve()
    if not filename.is_relative_to(ROOT) or not filename.is_file():
        return response(404, b"Not found")
    content_type = "application/wasm" if filename.suffix == ".wasm" else "text/javascript" if filename.suffix in (".js", ".mjs") else mimetypes.guess_type(filename.name)[0] or "application/octet-stream"
    return response(200, filename.read_bytes(), content_type)


async def relay(ws, host, port):
    METRICS["connections"] += 1
    reader, writer = await asyncio.wait_for(asyncio.open_connection(host, port), 2)

    async def receive():
        async for data in ws:
            if not isinstance(data, bytes):
                await ws.close(1003, "Binary frames required")
                break
            METRICS["bytes_to_ssh"] += len(data)
            writer.write(data)
            await writer.drain()

    async def transmit():
        while data := await reader.read(32768):
            METRICS["bytes_from_ssh"] += len(data)
            await ws.send(data)

    tasks = [asyncio.create_task(receive()), asyncio.create_task(transmit())]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            await task
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        writer.close()
        await writer.wait_closed()
        await ws.close()


async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--endpoint", required=True)
    arguments = parser.parse_args()
    endpoint = json.loads(Path(arguments.endpoint).read_text())
    async with serve(lambda ws: relay(ws, endpoint["host"], endpoint["port"]), "127.0.0.1", 5173,
                     origins=["http://127.0.0.1:5173"], process_request=http_request,
                     max_size=65536, max_queue=8, write_limit=32768, ping_interval=None):
        print("Debian OpenSSH proof bridge ready on loopback:5173", flush=True)
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
