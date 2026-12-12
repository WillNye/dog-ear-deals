# The deployed runtime, locally: the AWS Lambda Python 3.13 arm64 base image (with the Runtime Interface Emulator),
# the Lambda Web Adapter as an extension and the layer's exec wrapper. Keep LWA_VERSION in step with the layer in
# infra/stacks/proxy/variables.tf. The adapter is started through adapter-wrapper so tcp_tap.py sees its traffic.
ARG LWA_VERSION=0.9.1
FROM public.ecr.aws/awsguru/aws-lambda-adapter:${LWA_VERSION} AS lwa
FROM public.ecr.aws/lambda/python:3.13-arm64
COPY --from=lwa /lambda-adapter /opt/lambda-adapter-real
COPY adapter-wrapper /opt/extensions/lambda-adapter
COPY tcp_tap.py /opt/tcp_tap.py
COPY bootstrap /opt/bootstrap
COPY task/ /var/task/
# As infra/stacks/proxy/lambda.tf sets them; local_run.sh is run.sh with the fake SSM client.
ENV AWS_LAMBDA_EXEC_WRAPPER=/opt/bootstrap \
    AWS_LWA_INVOKE_MODE=response_stream \
    AWS_LWA_PORT=8080 \
    AWS_LWA_READINESS_CHECK_PATH=/healthz \
    _HANDLER=local_run.sh
ENTRYPOINT ["/usr/local/bin/aws-lambda-rie", "--runtime-interface-emulator-address", "0.0.0.0:9000", "/var/runtime/bootstrap"]
