"""Check GLM-5 BF16 Main KV sizes and Ascend resolver semantics on CPU.

Usage: python 01-kv-check.py /path/to/vllm-ascend
Requires Git, PyTorch and the pinned Ascend commit. No NPU or model weights.
"""
import ast
import subprocess
import sys

import torch

COMMIT = "32990265abad8ff8369dfdc4b2813da9e36d76a1"
FILE = ("tests/e2e/nightly/single_node/ops/singlecard_ops/"
        "test_hisparse_resolve_residency.py")
CONTEXT, TOP_K, BLOCK = 32 * 1024, 2048, 128


def check_sizes():
    # Per layer, payload only. Excludes Indexer K, padding and cache metadata.
    token_bytes = (512 + 64) * torch.empty((), dtype=torch.bfloat16).element_size()
    full_mib = CONTEXT * token_bytes / 2**20
    selected_mib = TOP_K * token_bytes / 2**20
    assert (token_bytes, full_mib, selected_mib) == (1152, 36, 2.25)
    print(f"BF16 Main KV: {token_bytes} B/token, {full_mib:g} MiB for {CONTEXT} tokens, "
          f"{selected_mib:g} MiB for {TOP_K} selected tokens per layer.")


def read_reference(repo):
    # Extract just the CPU function, avoiding the test module's torch_npu imports.
    source = subprocess.check_output(
        ["git", "-C", repo, "show", f"{COMMIT}:{FILE}"], encoding="utf-8"
    )
    node = next(n for n in ast.parse(source).body
                if isinstance(n, ast.FunctionDef) and n.name == "reference")
    scope = {"torch": torch}
    exec(compile(ast.Module(body=[node], type_ignores=[]), FILE, "exec"), scope)
    return scope["reference"]


def check_resolver(reference):
    # Synthetic unit test. Only the first page is absent from Resident.
    pages = CONTEXT // BLOCK
    request = torch.tensor([0], dtype=torch.int32)
    source = torch.arange(1, pages + 1, dtype=torch.int32)[None, :]
    resident = torch.arange(pages, dtype=torch.int32)[None, :]
    hot = torch.arange(pages, pages + TOP_K // BLOCK, dtype=torch.int32)[None, :]
    lru = torch.arange(TOP_K, dtype=torch.int32)[None, :]
    dgi = torch.full_like(lru, -1)
    dgi[0, 0] = BLOCK  # First Hot slot already contains the first host token.
    selected = torch.arange(TOP_K, dtype=torch.int32)[None, :]
    selected[:, 2:] += BLOCK - 2
    out, valid, src, dst, copies, _, _, stats = reference(
        selected, request, request, source, resident, hot, dgi, lru, BLOCK
    )
    assert valid.item() == TOP_K
    assert torch.equal(out[:, 2:], selected[:, 2:])  # Identity Resident mapping
    assert out[0, :2].tolist() == [CONTEXT, CONTEXT + 1]
    assert stats.tolist() == [1, 1] and copies.item() == 1
    assert (src[0, 0].item(), dst[0, 0].item()) == (BLOCK + 1, CONTEXT + 1)
    print("Ascend CPU reference: Resident and Hot hits, Host refill and copy count OK.")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python 01-kv-check.py /path/to/vllm-ascend")
    check_sizes()
    check_resolver(read_reference(sys.argv[1]))
