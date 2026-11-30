// Reads NDJSON {id, condition, record} cases and prints "id<TAB>T|F|E" per line.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"os"

	"github.com/mongoryhq/mongory-go"
)

type testCase struct {
	ID        int `json:"id"`
	Condition any `json:"condition"`
	Record    any `json:"record"`
}

func main() {
	f, err := os.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	defer f.Close()

	w := bufio.NewWriter(os.Stdout)
	defer w.Flush()

	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1024*1024), 10*1024*1024)
	for sc.Scan() {
		dec := json.NewDecoder(bytes.NewReader(sc.Bytes()))
		dec.UseNumber() // keep 30 and 30.0 distinct, as the conformance runner does
		var tc testCase
		if err := dec.Decode(&tc); err != nil {
			panic(err)
		}
		m, err := mongory.Compile(tc.Condition)
		switch {
		case err != nil:
			fmt.Fprintf(w, "%d\tE\n", tc.ID)
		case m.Match(tc.Record):
			fmt.Fprintf(w, "%d\tT\n", tc.ID)
		default:
			fmt.Fprintf(w, "%d\tF\n", tc.ID)
		}
	}
	if err := sc.Err(); err != nil {
		panic(err)
	}
}
