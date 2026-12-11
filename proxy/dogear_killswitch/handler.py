"""Spend-cap kill switch: blocks CloudFront traffic at the WAF, zeroes proxy concurrency, flips an SSM flag, notifies."""

from __future__ import annotations

import json
import os
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

import boto3

if TYPE_CHECKING:  # stubs are dev-only and absent from the Lambda runtime
    from mypy_boto3_cloudwatch import CloudWatchClient
    from mypy_boto3_lambda import LambdaClient
    from mypy_boto3_sns import SNSClient
    from mypy_boto3_ssm import SSMClient
    from mypy_boto3_wafv2 import WAFV2Client

GB_SECOND_USD = 0.0000133334
REQUEST_USD_PER_MILLION = 0.20
FREE_GB_SECONDS = 400_000
FREE_REQUESTS = 1_000_000

BLOCK_V4 = ["0.0.0.0/1", "128.0.0.0/1"]
BLOCK_V6 = ["::/1", "8000::/1"]
LOCK_RETRIES = 3
UNRESERVED = "unreserved"
SNS_REASON = "alarm or budget notification"


def estimate_month_to_date_usd(gb_seconds: float, invocations: int, *, assume_free_tier: bool) -> float:
    free_gbs = FREE_GB_SECONDS if assume_free_tier else 0
    free_req = FREE_REQUESTS if assume_free_tier else 0
    compute = max(0.0, gb_seconds - free_gbs) * GB_SECOND_USD
    requests = max(0, invocations - free_req) / 1_000_000 * REQUEST_USD_PER_MILLION
    return compute + requests


@dataclass
class Clients:
    wafv2: WAFV2Client
    lambda_: LambdaClient
    ssm: SSMClient
    sns: SNSClient
    cloudwatch: CloudWatchClient


def make_clients() -> Clients:
    return Clients(
        wafv2=boto3.client("wafv2", region_name="us-east-1"),  # CLOUDFRONT scope lives in us-east-1
        lambda_=boto3.client("lambda"),
        ssm=boto3.client("ssm"),
        sns=boto3.client("sns"),
        cloudwatch=boto3.client("cloudwatch"),
    )


def _log(action: str, outcome: str, failed: list[str] | None = None) -> None:
    print(json.dumps({"action": action, "outcome": outcome, "failed": failed or []}))


def _set_ip_set(c: Clients, name: str, ip_id: str, addresses: list[str]) -> list[str]:
    """Sets the IP set's addresses and returns the addresses it held before."""
    for attempt in range(LOCK_RETRIES + 1):
        current = c.wafv2.get_ip_set(Name=name, Scope="CLOUDFRONT", Id=ip_id)
        try:
            c.wafv2.update_ip_set(
                Name=name,
                Scope="CLOUDFRONT",
                Id=ip_id,
                Addresses=addresses,
                LockToken=current["LockToken"],
            )
            return list(current["IPSet"]["Addresses"])
        except c.wafv2.exceptions.WAFOptimisticLockException:
            if attempt == LOCK_RETRIES:
                raise
    raise AssertionError("unreachable")


def _apply(
    c: Clients,
    *,
    block: bool,
    reason: str,
    repeat_reason: str | None = None,
    quiet_if_already_blocking: bool = False,
) -> dict[str, Any]:
    """Applies (block=True) or clears every kill control, then notifies.

    With quiet_if_already_blocking, the notice is skipped when both IP sets were already blocking before this call,
    so a repeated kill of an already-killed proxy sends no e-mail. The steps still run (they are idempotent).
    repeat_reason replaces reason in the message when the IP sets were already blocking before this call.
    """
    env = os.environ
    failed: list[str] = []
    prior: dict[str, list[str]] = {}

    def step(name: str, fn: Callable[[], object]) -> None:
        try:
            fn()
        except Exception:  # noqa: BLE001 - best-effort: every step must be attempted
            failed.append(name)

    def set_ip(key: str, addresses: list[str]) -> None:
        prior[key] = _set_ip_set(c, env[f"IPSET_{key}_NAME"], env[f"IPSET_{key}_ID"], addresses)

    step("ipset_v4", lambda: set_ip("V4", BLOCK_V4 if block else []))
    step("ipset_v6", lambda: set_ip("V6", BLOCK_V6 if block else []))
    already_blocking = all(len(prior.get(key, [])) > 0 for key in ("V4", "V6"))

    def set_concurrency() -> None:
        name = env["PROXY_FUNCTION_NAME"]
        if not block and env["ENABLED_CONCURRENCY"] == UNRESERVED:
            c.lambda_.delete_function_concurrency(FunctionName=name)
            return
        c.lambda_.put_function_concurrency(
            FunctionName=name,
            ReservedConcurrentExecutions=0 if block else int(env["ENABLED_CONCURRENCY"]),
        )

    step("concurrency", set_concurrency)
    step(
        "ssm",
        lambda: c.ssm.put_parameter(
            Name=env["DISABLED_PARAM"], Value="true" if block else "false", Type="String", Overwrite=True
        ),
    )
    if already_blocking and repeat_reason is not None:
        reason = repeat_reason
    message = f"Dog-Ear Deals proxy disabled: {reason}" if block else f"Dog-Ear Deals proxy enabled: {reason}"
    if failed:
        message += f" (failed steps: {', '.join(failed)})"
    notify = not (quiet_if_already_blocking and already_blocking)
    if notify:
        step("notify", lambda: c.sns.publish(TopicArn=env["NOTICES_TOPIC_ARN"], Message=message))

    action = "kill" if block else "enable"
    result: dict[str, Any] = {"ok": not failed}
    if failed:
        result["failed"] = failed
    if quiet_if_already_blocking:
        result["notified"] = notify
    _log(action, "partial_failure" if failed else "ok", failed)
    return result


def _month_to_date(c: Clients) -> tuple[float, int]:
    now = datetime.now(UTC)
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    dims = [{"Name": "FunctionName", "Value": os.environ["PROXY_FUNCTION_NAME"]}]

    def query(qid: str, metric: str) -> dict[str, Any]:
        return {
            "Id": qid,
            "MetricStat": {
                "Metric": {"Namespace": "AWS/Lambda", "MetricName": metric, "Dimensions": dims},
                "Period": 86400,
                "Stat": "Sum",
            },
            "ReturnData": True,
        }

    totals = {"duration": 0.0, "invocations": 0.0}
    kwargs: dict[str, Any] = {
        "MetricDataQueries": [query("duration", "Duration"), query("invocations", "Invocations")],
        "StartTime": start,
        "EndTime": now,
    }
    while True:
        resp = c.cloudwatch.get_metric_data(**kwargs)
        for result in resp["MetricDataResults"]:
            totals[result["Id"]] += sum(result.get("Values", []))
        token = resp.get("NextToken")
        if not token:
            break
        kwargs["NextToken"] = token
    gb_seconds = totals["duration"] / 1000 * float(os.environ["MEMORY_GB"])
    return gb_seconds, int(totals["invocations"])


def _estimate(c: Clients) -> float:
    gb_seconds, invocations = _month_to_date(c)
    free = os.environ.get("ASSUME_FREE_TIER", "true").lower() == "true"
    return estimate_month_to_date_usd(gb_seconds, invocations, assume_free_tier=free)


def _check(c: Clients) -> dict[str, Any]:
    try:
        estimate = _estimate(c)
    except Exception:  # noqa: BLE001 - reported, never fatal
        _log("check", "metrics_unavailable")
        return {"ok": False, "error": "metrics_unavailable"}
    budget = float(os.environ["BUDGET_USD"])
    if estimate >= budget:
        # Also re-kills after a manual enable while still over budget: the cap is a cap. The notice goes out once per
        # kill (skipped while the IP sets were already blocking), not every hour.
        reason = f"month-to-date estimate ${estimate:.2f} is at or above the ${budget:.2f} budget"
        repeat_reason = (
            f"still over budget: month-to-date estimate ${estimate:.2f} is at or above the ${budget:.2f} budget; "
            "enable has no lasting effect until next month or a higher BUDGET_USD"
        )
        result = _apply(c, block=True, reason=reason, repeat_reason=repeat_reason, quiet_if_already_blocking=True)
        return {**result, "killed": True, "estimate_usd": round(estimate, 2)}
    _log("check", "under_budget")
    return {"ok": True, "killed": False, "estimate_usd": round(estimate, 2)}


def _status(c: Clients) -> dict[str, Any]:
    env = os.environ
    blocking: bool | None
    try:
        sets = [
            c.wafv2.get_ip_set(Name=env["IPSET_V4_NAME"], Scope="CLOUDFRONT", Id=env["IPSET_V4_ID"]),
            c.wafv2.get_ip_set(Name=env["IPSET_V6_NAME"], Scope="CLOUDFRONT", Id=env["IPSET_V6_ID"]),
        ]
        blocking = all(len(s["IPSet"]["Addresses"]) > 0 for s in sets)
    except Exception:  # noqa: BLE001 - reported, never fatal
        blocking = None
    concurrency: int | str | None
    try:
        reserved = c.lambda_.get_function_concurrency(FunctionName=env["PROXY_FUNCTION_NAME"]).get(
            "ReservedConcurrentExecutions"
        )
        concurrency = UNRESERVED if reserved is None else reserved
    except Exception:  # noqa: BLE001 - reported, never fatal
        concurrency = None
    try:
        disabled: str | None = c.ssm.get_parameter(Name=env["DISABLED_PARAM"])["Parameter"].get("Value")
    except Exception:  # noqa: BLE001 - reported, never fatal
        disabled = None
    try:
        estimate: float | None = round(_estimate(c), 2)
    except Exception:  # noqa: BLE001 - reported, never fatal
        estimate = None
    _log("status", "ok")
    return {
        "ipsets_blocking": blocking,
        "concurrency": concurrency,
        "disabled_param": disabled,
        "estimate_usd": estimate,
        "budget_usd": float(env["BUDGET_USD"]),
    }


def _action_of(event: dict[str, Any]) -> str | None:
    action = event.get("action")
    if isinstance(action, str):
        return action
    records = event.get("Records")
    if (
        isinstance(records, list)
        and records
        and isinstance(records[0], dict)
        and records[0].get("EventSource") == "aws:sns"
    ):
        return "kill"
    return None


def _clean_reason(raw: str) -> str:
    cleaned = "".join(ch for ch in raw if ch.isprintable())[:200].strip()
    return cleaned or SNS_REASON


def handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    action = _action_of(event)
    if action is None or action not in ("kill", "enable", "check", "status"):
        _log("unknown", "rejected")
        return {"ok": False, "error": "unknown_action"}
    c = make_clients()
    if action == "kill":
        raw = event.get("reason")
        reason = _clean_reason(raw) if isinstance(raw, str) else SNS_REASON
        return _apply(c, block=True, reason=reason)
    if action == "enable":
        return _apply(c, block=False, reason="re-enabled by owner")
    if action == "check":
        return _check(c)
    return _status(c)
