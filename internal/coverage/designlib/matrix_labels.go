package designlib

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
)

// Labels are for display only. The original id remains the key for
// filters, comparisons and the full assignment in the evidence detail.
func matrixAxis(id string) string {
	switch {
	case id == "self.pseudo.focus":
		return "plain :focus"
	case id == "self.keyboard-focus":
		return "keyboard focus"
	case strings.HasPrefix(id, "self.pseudo."):
		return strings.TrimPrefix(id, "self.pseudo.")
	case strings.HasPrefix(id, "self.attr."):
		return strings.TrimPrefix(id, "self.attr.")
	case strings.HasPrefix(id, "media."):
		return strings.TrimPrefix(id, "media.")
	case strings.HasPrefix(id, "self.class."):
		class := strings.TrimPrefix(id, "self.class.")
		if _, modifier, ok := strings.Cut(class, "--"); ok && modifier != "" {
			switch modifier {
			case "xs", "sm", "md", "lg", "xl", "xxl":
				return "size: " + modifier
			}
			return modifier
		}
		return "." + class
	default:
		return id
	}
}

func matrixValue(id, value string) string {
	label := matrixAxis(id)
	if value == "on" {
		return label
	}
	return label + ": " + strings.TrimPrefix(value, "=")
}

func matrixState(a Assignment) string {
	if len(a) == 0 {
		return "base"
	}
	var labels []string
	for _, part := range a {
		id, value, _ := strings.Cut(part, "=")
		if value != "unknown" {
			labels = append(labels, matrixValue(id, value))
		}
	}
	if len(labels) == 0 {
		return "unknown"
	}
	return strings.Join(labels, " + ")
}

type axisCount struct {
	Group, Label string
	Count        int
}

// DisplayColors formats computed sRGB values as hex, including colors embedded
// in shadows. Keep authored CSS and raw full-detail evidence intact.
var computedColor = regexp.MustCompile(`\brgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([0-9.]+))?\s*\)`)

func DisplayColors(s string) string {
	return computedColor.ReplaceAllStringFunc(s, func(v string) string {
		m := computedColor.FindStringSubmatch(v)
		rgb, ok := parseRGBFunc("rgb(" + strings.Join(m[1:4], ",") + ")")
		if !ok {
			return v
		}
		if m[4] == "" {
			return rgb
		}
		alpha, err := strconv.ParseFloat(m[4], 64)
		if err != nil || alpha < 0 || alpha > 1 {
			return v
		}
		return fmt.Sprintf("%s%02x", rgb, int(math.Round(alpha*255)))
	})
}

func displayColors(s string) string { return DisplayColors(s) }
func grouped(s string) string {
	if s == "unknown" {
		return s
	}
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return s
}

func axisGroup(id string) string {
	switch {
	case strings.HasPrefix(id, "self.class."):
		return "Variant"
	case strings.HasPrefix(id, "media."):
		return "Media"
	default:
		return "State"
	}
}

type axisTag struct{ Group, Label string }

func axisTags(a Assignment, rendered bool) []axisTag {
	var tags []axisTag
	for _, part := range a {
		id, value, _ := strings.Cut(part, "=")
		if value != "unknown" {
			group := axisGroup(id)
			if rendered && group == "Variant" {
				group = "Synthetic"
			}
			tags = append(tags, axisTag{group, matrixValue(id, value)})
		}
	}
	return tags
}

type axisLinks struct {
	Group string
	Links []matrixLink
}

func axisGroups(links []matrixLink) []axisLinks {
	groups := map[string][]matrixLink{}
	for _, link := range links {
		groups[link.Group] = append(groups[link.Group], link)
	}
	var ordered []axisLinks
	for _, name := range []string{"Variant", "State", "Media"} {
		if len(groups[name]) > 0 {
			ordered = append(ordered, axisLinks{name, groups[name]})
		}
	}
	return ordered
}
