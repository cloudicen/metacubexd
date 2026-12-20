ARG BASE=node:24-alpine
FROM ${BASE} AS tools
USER root
RUN apk add --no-cache nftables iproute2
FROM tools
WORKDIR /lab
COPY lab.cjs ./
ENTRYPOINT ["node","lab.cjs"]
