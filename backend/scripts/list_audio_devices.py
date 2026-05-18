import sounddevice as sd

def list_devices():
    print("Available Audio Devices:\n")
    print(sd.query_devices())
    
    print("\n" + "="*50)
    print("Find your Aggregate Device (or BlackHole/Microphone) above.")
    print("Take note of its ID (the integer on the left).")
    print("You will need to pass this ID to the audio capture module.")
    print("="*50 + "\n")

if __name__ == "__main__":
    list_devices()
