//go:build !windows

package main

import (
	"context"
	"net"
)

func dialPipe(ctx context.Context, path string) (net.Conn, error) {
	return (&net.Dialer{}).DialContext(ctx, "unix", path)
}
