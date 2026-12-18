import json
from collections.abc import Iterator
from typing import Any

import boto3
import pytest
from botocore.stub import Stubber

from dogear_killswitch import handler as ks

TOPIC = "arn:aws:sns:us-east-2:111111111111:dogear-notices"
BLOCK_V4 = ["0.0.0.0/1", "128.0.0.0/1"]
BLOCK_V6 = ["::/1", "8000::/1"]


class Env:
    def __init__(self) -> None:
        kw: dict[str, Any] = {"aws_access_key_id": "x", "aws_secret_access_key": "x"}
        self.clients = ks.Clients(
            wafv2=boto3.client("wafv2", region_name="us-east-1", **kw),
            lambda_=boto3.client("lambda", region_name="us-east-2", **kw),
            ssm=boto3.client("ssm", region_name="us-east-2", **kw),
            sns=boto3.client("sns", region_name="us-east-2", **kw),
            cloudwatch=boto3.client("cloudwatch", region_name="us-east-2", **kw),
        )
        self.waf = Stubber(self.clients.wafv2)
        self.lam = Stubber(self.clients.lambda_)
        self.ssm = Stubber(self.clients.ssm)
        self.sns = Stubber(self.clients.sns)
        self.cw = Stubber(self.clients.cloudwatch)
        self.all = [self.waf, self.lam, self.ssm, self.sns, self.cw]
        for s in self.all:
            s.activate()

    def get_ipset(self, name: str, ip_id: str, version: str, addresses: list[str], token: str = "tok") -> None:
        self.waf.add_response(
            "get_ip_set",
            {
                "IPSet": {
                    "Name": name,
                    "Id": ip_id,
                    "ARN": "arn:aws:wafv2:us-east-1:111111111111:global/ipset/x/1",
                    "IPAddressVersion": version,
                    "Addresses": addresses,
                },
                "LockToken": token,
            },
            {"Name": name, "Scope": "CLOUDFRONT", "Id": ip_id},
        )

    def update_ipset(self, name: str, ip_id: str, addresses: list[str], token: str = "tok") -> None:
        self.waf.add_response(
            "update_ip_set",
            {"NextLockToken": "next"},
            {"Name": name, "Scope": "CLOUDFRONT", "Id": ip_id, "Addresses": addresses, "LockToken": token},
        )

    def block_flow(self, v4: list[str], v6: list[str]) -> None:
        self.get_ipset("dogear-v4", "id4", "IPV4", [])
        self.update_ipset("dogear-v4", "id4", v4)
        self.get_ipset("dogear-v6", "id6", "IPV6", [])
        self.update_ipset("dogear-v6", "id6", v6)

    def concurrency(self, n: int) -> None:
        self.lam.add_response(
            "put_function_concurrency",
            {"ReservedConcurrentExecutions": n},
            {"FunctionName": "dogear-proxy", "ReservedConcurrentExecutions": n},
        )

    def ssm_put(self, value: str) -> None:
        self.ssm.add_response(
            "put_parameter",
            {"Version": 1},
            {"Name": "/dogear/prod/proxy-disabled", "Value": value, "Type": "String", "Overwrite": True},
        )

    def publish(self, matcher: Any = None) -> None:
        self.sns.add_response("publish", {"MessageId": "m"}, {"TopicArn": TOPIC, "Message": matcher or ks_any})

    def metrics(self, duration_ms: float, invocations: float) -> None:
        self.cw.add_response(
            "get_metric_data",
            {
                "MetricDataResults": [
                    {"Id": "duration", "Values": [duration_ms] if duration_ms else []},
                    {"Id": "invocations", "Values": [invocations] if invocations else []},
                ]
            },
        )

    def verify(self) -> None:
        for s in self.all:
            s.assert_no_pending_responses()


class _Any:
    def __eq__(self, other: object) -> bool:
        return True


ks_any = _Any()


@pytest.fixture
def env(monkeypatch: pytest.MonkeyPatch) -> Iterator[Env]:
    for k, v in {
        "PROXY_FUNCTION_NAME": "dogear-proxy",
        "ENABLED_CONCURRENCY": "40",
        "IPSET_V4_NAME": "dogear-v4",
        "IPSET_V4_ID": "id4",
        "IPSET_V6_NAME": "dogear-v6",
        "IPSET_V6_ID": "id6",
        "DISABLED_PARAM": "/dogear/prod/proxy-disabled",
        "NOTICES_TOPIC_ARN": TOPIC,
        "BUDGET_USD": "4",
        "MEMORY_GB": "0.25",
        "ASSUME_FREE_TIER": "true",
    }.items():
        monkeypatch.setenv(k, v)
    e = Env()
    monkeypatch.setattr(ks, "make_clients", lambda: e.clients)
    yield e
    for s in e.all:
        s.deactivate()


def test_estimate_with_free_tier() -> None:
    assert ks.estimate_month_to_date_usd(700_000, 0, assume_free_tier=True) == pytest.approx(4.00, abs=0.01)


def test_estimate_without_free_tier() -> None:
    assert ks.estimate_month_to_date_usd(300_000, 0, assume_free_tier=False) == pytest.approx(4.00, abs=0.01)


def test_estimate_requests_cost() -> None:
    assert ks.estimate_month_to_date_usd(0, 6_000_000, assume_free_tier=True) == pytest.approx(1.0, abs=0.01)


def test_kill_blocks_everything(env: Env) -> None:
    env.block_flow(BLOCK_V4, BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    env.publish("Dog-Ear Deals proxy disabled: manual")
    assert ks.handler({"action": "kill", "reason": "manual"}, None) == {"ok": True}
    env.verify()


def test_kill_publishes_to_notices_topic_only(env: Env) -> None:
    env.block_flow(BLOCK_V4, BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    env.publish()
    ks.handler({"action": "kill"}, None)
    # Stubber pins TopicArn and rejects any call beyond the one queued publish.
    env.verify()


def test_sns_event_means_kill(env: Env) -> None:
    env.block_flow(BLOCK_V4, BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    env.publish("Dog-Ear Deals proxy disabled: alarm or budget notification")
    event = {"Records": [{"EventSource": "aws:sns", "Sns": {"Message": "secret body text"}}]}
    assert ks.handler(event, None) == {"ok": True}
    env.verify()


def test_enable_restores(env: Env) -> None:
    env.block_flow([], [])
    env.concurrency(40)
    env.ssm_put("false")
    env.publish()
    assert ks.handler({"action": "enable"}, None) == {"ok": True}
    env.verify()


def test_check_under_budget_does_nothing(env: Env) -> None:
    env.metrics(1_000_000, 1000)
    result = ks.handler({"action": "check"}, None)
    assert result["ok"] is True and result["killed"] is False
    env.verify()


def test_check_over_budget_kills(env: Env) -> None:
    # 3.2e9 ms * 0.25 GB / 1000 = 800k GB-s -> (800k-400k)*1.33e-5 = $5.33
    env.metrics(3_200_000_000, 10)
    env.block_flow(BLOCK_V4, BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    env.publish("Dog-Ear Deals proxy disabled: month-to-date estimate $5.33 is at or above the $4.00 budget")
    result = ks.handler({"action": "check"}, None)
    assert result["ok"] is True and result["killed"] is True and result["notified"] is True
    env.verify()


def test_repeat_reason_is_used_only_when_already_blocking(env: Env) -> None:
    env.get_ipset("dogear-v4", "id4", "IPV4", BLOCK_V4)
    env.update_ipset("dogear-v4", "id4", BLOCK_V4)
    env.get_ipset("dogear-v6", "id6", "IPV6", BLOCK_V6)
    env.update_ipset("dogear-v6", "id6", BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    env.publish("Dog-Ear Deals proxy disabled: still over budget: repeat")
    result = ks._apply(env.clients, block=True, reason="first", repeat_reason="still over budget: repeat")
    assert result == {"ok": True}
    env.verify()


def test_check_over_budget_when_already_killed_is_silent(env: Env) -> None:
    env.metrics(3_200_000_000, 10)
    env.get_ipset("dogear-v4", "id4", "IPV4", BLOCK_V4)
    env.update_ipset("dogear-v4", "id4", BLOCK_V4)
    env.get_ipset("dogear-v6", "id6", "IPV6", BLOCK_V6)
    env.update_ipset("dogear-v6", "id6", BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    # No publish queued: the Stubber rejects any sns.publish call, which would show up as a failed notify step.
    result = ks.handler({"action": "check"}, None)
    assert result == {"ok": True, "notified": False, "killed": True, "estimate_usd": 5.33}
    env.verify()


def test_check_after_manual_enable_rekills_and_notifies_once(env: Env) -> None:
    # Hour 1 after enable: the IP sets are empty, so the check re-kills and sends one notice.
    env.metrics(3_200_000_000, 10)
    env.block_flow(BLOCK_V4, BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    env.publish()
    assert ks.handler({"action": "check"}, None)["notified"] is True
    env.verify()
    # Hour 2: still over budget and already blocking, so no second notice.
    env.metrics(3_200_000_000, 10)
    env.get_ipset("dogear-v4", "id4", "IPV4", BLOCK_V4)
    env.update_ipset("dogear-v4", "id4", BLOCK_V4)
    env.get_ipset("dogear-v6", "id6", "IPV6", BLOCK_V6)
    env.update_ipset("dogear-v6", "id6", BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    assert ks.handler({"action": "check"}, None)["notified"] is False
    env.verify()


def test_check_notifies_when_prior_state_unknown(env: Env) -> None:
    # If an IP set cannot be read, the kill is not known to be in place already, so the notice still goes out.
    env.metrics(3_200_000_000, 10)
    env.waf.add_client_error("get_ip_set", "WAFInternalErrorException")
    env.get_ipset("dogear-v6", "id6", "IPV6", BLOCK_V6)
    env.update_ipset("dogear-v6", "id6", BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    env.publish()
    result = ks.handler({"action": "check"}, None)
    assert result["notified"] is True and result["failed"] == ["ipset_v4"]
    env.verify()


def test_check_metrics_failure_does_not_kill(env: Env, capsys: pytest.CaptureFixture[str]) -> None:
    env.cw.add_client_error("get_metric_data", "AccessDenied", "arn:secret-detail")
    assert ks.handler({"action": "check"}, None) == {"ok": False, "error": "metrics_unavailable"}
    assert "secret-detail" not in capsys.readouterr().out
    env.verify()


def test_kill_is_idempotent(env: Env) -> None:
    env.get_ipset("dogear-v4", "id4", "IPV4", BLOCK_V4)
    env.update_ipset("dogear-v4", "id4", BLOCK_V4)
    env.get_ipset("dogear-v6", "id6", "IPV6", BLOCK_V6)
    env.update_ipset("dogear-v6", "id6", BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    env.publish()
    assert ks.handler({"action": "kill"}, None) == {"ok": True}
    env.verify()


def test_kill_continues_after_waf_failure(env: Env) -> None:
    env.waf.add_client_error("get_ip_set", "WAFInternalErrorException")
    env.get_ipset("dogear-v6", "id6", "IPV6", [])
    env.update_ipset("dogear-v6", "id6", BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    env.publish("Dog-Ear Deals proxy disabled: x (failed steps: ipset_v4)")
    assert ks.handler({"action": "kill", "reason": "x"}, None) == {"ok": False, "failed": ["ipset_v4"]}
    env.verify()


def test_waf_lock_retry(env: Env) -> None:
    env.get_ipset("dogear-v4", "id4", "IPV4", [], token="old")
    env.waf.add_client_error("update_ip_set", "WAFOptimisticLockException")
    env.get_ipset("dogear-v4", "id4", "IPV4", [], token="new")
    env.update_ipset("dogear-v4", "id4", BLOCK_V4, token="new")
    env.get_ipset("dogear-v6", "id6", "IPV6", [])
    env.update_ipset("dogear-v6", "id6", BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    env.publish()
    assert ks.handler({"action": "kill"}, None) == {"ok": True}
    env.verify()


def test_status(env: Env) -> None:
    env.get_ipset("dogear-v4", "id4", "IPV4", BLOCK_V4)
    env.get_ipset("dogear-v6", "id6", "IPV6", BLOCK_V6)
    env.lam.add_response(
        "get_function_concurrency", {"ReservedConcurrentExecutions": 0}, {"FunctionName": "dogear-proxy"}
    )
    env.ssm.add_response(
        "get_parameter",
        {"Parameter": {"Name": "p", "Value": "true"}},
        {"Name": "/dogear/prod/proxy-disabled"},
    )
    env.metrics(0, 0)
    result = ks.handler({"action": "status"}, None)
    assert result == {
        "ipsets_blocking": True,
        "concurrency": 0,
        "disabled_param": "true",
        "estimate_usd": 0.0,
        "budget_usd": 4.0,
    }
    env.verify()


def test_unknown_action_rejected(env: Env) -> None:
    assert ks.handler({"action": "nope"}, None)["ok"] is False


def test_logs_are_json_without_event_bodies(env: Env, capsys: pytest.CaptureFixture[str]) -> None:
    env.block_flow(BLOCK_V4, BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    env.publish()
    ks.handler({"Records": [{"EventSource": "aws:sns", "Sns": {"Message": "secret body text"}}]}, None)
    out = capsys.readouterr().out
    assert "secret body text" not in out
    for line in out.strip().splitlines():
        assert json.loads(line)["action"] == "kill"


def test_reason_is_capped_and_stripped(env: Env) -> None:
    env.block_flow(BLOCK_V4, BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    env.publish("Dog-Ear Deals proxy disabled: " + "a" * 200)
    assert ks.handler({"action": "kill", "reason": "\n\x00" + "a" * 500}, None) == {"ok": True}
    env.verify()


def test_lock_retry_exhaustion_fails_step_but_continues(env: Env) -> None:
    for _ in range(4):  # initial attempt + 3 retries
        env.get_ipset("dogear-v4", "id4", "IPV4", [])
        env.waf.add_client_error("update_ip_set", "WAFOptimisticLockException")
    env.get_ipset("dogear-v6", "id6", "IPV6", [])
    env.update_ipset("dogear-v6", "id6", BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    env.publish()
    assert ks.handler({"action": "kill"}, None) == {"ok": False, "failed": ["ipset_v4"]}
    env.verify()


def test_enable_partial_failure(env: Env) -> None:
    env.get_ipset("dogear-v4", "id4", "IPV4", BLOCK_V4)
    env.update_ipset("dogear-v4", "id4", [])
    env.waf.add_client_error("get_ip_set", "WAFInternalErrorException")
    env.concurrency(40)
    env.ssm_put("false")
    env.publish("Dog-Ear Deals proxy enabled: re-enabled by owner (failed steps: ipset_v6)")
    assert ks.handler({"action": "enable"}, None) == {"ok": False, "failed": ["ipset_v6"]}
    env.verify()


def test_bad_enabled_concurrency_only_fails_that_step(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ENABLED_CONCURRENCY", "forty")
    env.block_flow([], [])
    env.ssm_put("false")
    env.publish()
    assert ks.handler({"action": "enable"}, None) == {"ok": False, "failed": ["concurrency"]}
    env.verify()


def test_status_survives_ssm_failure(env: Env) -> None:
    env.waf.add_client_error("get_ip_set", "WAFInternalErrorException")
    env.lam.add_client_error("get_function_concurrency", "ServiceException")
    env.ssm.add_client_error("get_parameter", "ParameterNotFound")
    env.cw.add_client_error("get_metric_data", "AccessDenied")
    assert ks.handler({"action": "status"}, None) == {
        "ipsets_blocking": None,
        "concurrency": None,
        "disabled_param": None,
        "estimate_usd": None,
        "budget_usd": 4.0,
    }


def test_enable_unreserved_deletes_concurrency(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ENABLED_CONCURRENCY", "unreserved")
    env.block_flow([], [])
    env.lam.add_response("delete_function_concurrency", {}, {"FunctionName": "dogear-proxy"})
    env.ssm_put("false")
    env.publish()
    assert ks.handler({"action": "enable"}, None) == {"ok": True}
    env.verify()


def test_enable_with_number_still_puts(env: Env) -> None:
    env.block_flow([], [])
    env.concurrency(40)
    env.ssm_put("false")
    env.publish()
    assert ks.handler({"action": "enable"}, None) == {"ok": True}
    env.verify()


def test_kill_sets_zero_even_when_unreserved(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ENABLED_CONCURRENCY", "unreserved")
    env.block_flow(BLOCK_V4, BLOCK_V6)
    env.concurrency(0)
    env.ssm_put("true")
    env.publish()
    assert ks.handler({"action": "kill"}, None) == {"ok": True}
    env.verify()


def test_status_reports_unreserved(env: Env) -> None:
    env.get_ipset("dogear-v4", "id4", "IPV4", [])
    env.get_ipset("dogear-v6", "id6", "IPV6", [])
    env.lam.add_response("get_function_concurrency", {}, {"FunctionName": "dogear-proxy"})
    env.ssm.add_response(
        "get_parameter",
        {"Parameter": {"Name": "p", "Value": "false"}},
        {"Name": "/dogear/prod/proxy-disabled"},
    )
    env.metrics(0, 0)
    result = ks.handler({"action": "status"}, None)
    assert result["concurrency"] == "unreserved"
    env.verify()


def test_enable_unreserved_delete_failure_reported(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ENABLED_CONCURRENCY", "unreserved")
    env.block_flow([], [])
    env.lam.add_client_error("delete_function_concurrency", "ServiceException")
    env.ssm_put("false")
    env.publish("Dog-Ear Deals proxy enabled: re-enabled by owner (failed steps: concurrency)")
    assert ks.handler({"action": "enable"}, None) == {"ok": False, "failed": ["concurrency"]}
    env.verify()
