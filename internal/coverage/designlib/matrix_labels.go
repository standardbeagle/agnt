package designlib

import "strings"

// Labels are for display only. The original id remains the key for
// filters, comparisons and the full assignment in the evidence detail.
func matrixAxis(id string) string {
	switch {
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
