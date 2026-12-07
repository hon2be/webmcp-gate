package main

import (
	"context"
	"github.com/Microsoft/go-winio"
	"net"
)

func dialPipe(ctx context.Context, path string) (net.Conn, error) {
	return winio.DialPipeContext(ctx, path)
}
