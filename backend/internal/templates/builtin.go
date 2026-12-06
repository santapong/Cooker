package templates

import "encoding/json"

// BuiltIn returns the starter presets in display order. Their IDs are stable
// across installations and the catalog works without a database connection.
func BuiltIn() []Template {
	return []Template{
		{
			ID:          "build-image",
			Name:        "Build an image",
			Description: "Build an OCI image from a Dockerfile. Choose a source repository and set the image tag before running.",
			Category:    "Build",
			Enabled:     true,
			Schema: json.RawMessage(`{
				"stages":[
					{"id":"build","name":"Build image","type":"build","position":{"x":80,"y":160},"config":{"dockerfile":"Dockerfile","context":".","tags":["your-app:dev"]}}
				],
				"edges":[]
			}`),
		},
		{
			ID:          "review-publish",
			Name:        "Review and publish",
			Description: "Build an image, pause for approval, then push to a registry. Set the source repository, image, and registry before running.",
			Category:    "Release",
			Enabled:     true,
			Schema: json.RawMessage(`{
				"stages":[
					{"id":"build","name":"Build image","type":"build","position":{"x":80,"y":160},"config":{"dockerfile":"Dockerfile","context":".","tags":["your-app:dev"]}},
					{"id":"approve","name":"Approve publication","type":"approval","position":{"x":370,"y":160},"config":{"requiredApprovers":1}},
					{"id":"push","name":"Push image","type":"push","position":{"x":660,"y":160},"config":{"image":"your-app:dev","registry":"registry.example.invalid","repository":"your-app:dev"}}
				],
				"edges":[
					{"id":"build-approve","source":"build","target":"approve","condition":"success"},
					{"id":"approve-push","source":"approve","target":"push","condition":"success"}
				]
			}`),
		},
	}
}
